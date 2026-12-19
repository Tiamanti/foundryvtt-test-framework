// Shared by the Warhammer systems, which are all built on warhammer-lib. See index.mjs for the interface.

/**
 * A copy of a compendium actor. Accepts the same options as the system's other helpers, applied on top of the original.
 *
 * @param {string} name - name in the test world
 * @param {string} pack - e.g. "wfrp4e-core.actors"
 * @param {object} [options]
 * @param {string} [options.source=name] - name in the compendium
 */
export const fromCompendium = (name, pack, options = {}) => ({ kind: "compendium", name, pack, source: name, ...options })

export async function initialiseModules(fw, moduleIds) {
    const premium = moduleIds.filter(id => game.modules.get(id).flags.initializationPacks?.length)
    if (!premium.length) return

    // warhammer-lib does not expose its importer, so use its window the way a GM would.
    const menu = [...game.settings.menus.values()].find(m => m.type.DEFAULT_OPTIONS?.id === "module-initializer")
    if (!menu) throw new Error("The module initialisation window of warhammer-lib was not found")
    const app = new menu.type()
    await app.render({ force: true })
    for (const id of premium) {
        const button = app.element.querySelector(`[data-module="${id}"] [data-action="initialize"], [data-module="${id}"][data-action="initialize"]`)
        if (!button) throw new Error(`warhammer-lib offers no initialisation for "${id}"`)
        button.click()
        const confirm = await fw.waitForElement('.initialization button[data-action="yes"]')
        confirm.click()
        // The import runs in the background, with pauses between compendiums.
        await fw.settle({ quiet: 2000, timeout: 300_000 })
        if (!game.settings.get(id, "initialized")) throw new Error(`"${id}" was not initialised`)
    }
    await app.close()
}

export async function loadFromCompendium(packId, name) {
    const pack = game.packs.get(packId)
    if (!pack) throw new Error(`Compendium "${packId}" does not exist. Available: ${game.packs.map(p => p.collection).join(", ")}`)
    const entry = pack.index.getName(name)
    if (!entry) throw new Error(`"${name}" was not found in compendium "${packId}"`)
    return game.actors.fromCompendium(await pack.getDocument(entry._id))
}

/**
 * @param {string} name
 * @param {(item: object) => boolean} [filter] - tells items of the same name apart
 * @param {string} [label] - what to call the item if it is not found
 */
export async function findItem(name, filter = () => true, label = `Item "${name}"`) {
    for (const pack of game.packs.filter(p => p.documentName === "Item")) {
        for (const entry of pack.index.filter(e => e.name === name)) {
            const item = (await pack.getDocument(entry._id)).toObject()
            if (filter(item)) return item
        }
    }
    throw new Error(`${label} was not found in any installed compendium`)
}

/** Actor data for characteristic values such as { ws: 40 }, stored in the given field of each characteristic. */
export function characteristicData(actorName, values, known, field) {
    for (const key of Object.keys(values)) {
        if (!known.includes(key)) throw new Error(`"${actorName}" has unknown characteristic "${key}". Known: ${known.join(", ")}`)
    }
    return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { [field]: value }]))
}
