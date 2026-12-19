/**
 * A player character. Characteristics default to 20, and every basic skill is included.
 *
 * @param {string} name
 * @param {object} [options]
 * @param {number} [options.move=4]
 * @param {Record<string, number>} [options.characteristics] - e.g. { ws: 40, ag: 35 }
 * @param {Record<string, number>} [options.skills] - final skill values, e.g. { Perception: 40 }. At least the characteristic.
 * @param {string[]} [options.items] - names of trappings, talents, spells... from the installed compendiums
 * @param {number} [options.fortune]
 * @param {string} [options.owner] - user owning this actor; their first one becomes their assigned character
 */
export const character = (name, options = {}) => ({ kind: "actor", type: "character", name, ...options })

/** An NPC, with the same options as a character. */
export const npc = (name, options = {}) => ({ kind: "actor", type: "npc", name, ...options })

/**
 * A copy of a compendium actor. Accepts the same options, applied on top of the original.
 *
 * @param {string} name - name in the test world
 * @param {string} pack - e.g. "wfrp4e-core.actors"
 * @param {object} [options]
 * @param {string} [options.source=name] - name in the compendium
 */
export const fromCompendium = (name, pack, options = {}) => ({ kind: "compendium", name, pack, source: name, ...options })

export async function createActor(definition, data) {
    const { kind, name, type, pack, source, move, characteristics = {}, skills = {}, items = [], fortune } = definition
    const known = Object.keys(game.wfrp4e.config.characteristics)
    const system = {}
    const set = (path, value) => foundry.utils.setProperty(system, path, value)
    if (kind === "actor") {
        for (const key of known) set(`characteristics.${key}.initial`, 20)
        set("details.move.value", 4)
    }
    for (const [key, value] of Object.entries(characteristics)) {
        if (!known.includes(key)) throw new Error(`"${name}" has unknown characteristic "${key}". Known: ${known.join(", ")}`)
        set(`characteristics.${key}.initial`, value)
    }
    if (move !== undefined) set("details.move.value", move)
    if (fortune !== undefined) set("status.fortune.value", fortune)

    const base = kind === "compendium" ? await loadFromCompendium(pack, source) : { type }
    // Creating NPCs normally opens a dialog asking whether to add the basic skills.
    const actor = await Actor.create(foundry.utils.mergeObject(base, { ...data, system }), { skipItems: true })
    if (kind === "actor") await addItems(actor, await actor.system.getInitialItems())

    for (const item of items) await addItems(actor, [await findItem(item)])
    for (const [skill, value] of Object.entries(skills)) await setSkill(actor, skill, value)
    return actor
}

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

async function loadFromCompendium(packId, name) {
    const pack = game.packs.get(packId)
    if (!pack) throw new Error(`Compendium "${packId}" does not exist. Available: ${game.packs.map(p => p.collection).join(", ")}`)
    const entry = pack.index.getName(name)
    if (!entry) throw new Error(`"${name}" was not found in compendium "${packId}"`)
    return game.actors.fromCompendium(await pack.getDocument(entry._id))
}

async function findItem(name) {
    for (const pack of game.packs.filter(p => p.documentName === "Item")) {
        const entry = pack.index.getName(name)
        if (entry) return (await pack.getDocument(entry._id)).toObject()
    }
    throw new Error(`Item "${name}" was not found in any installed compendium`)
}

const addItems = (actor, items) => actor.createEmbeddedDocuments("Item", items, { skipSpecialisationChoice: true })

async function setSkill(actor, name, value) {
    let skill = actor.itemTypes.skill.find(s => s.name === name)
    if (!skill) [skill] = await addItems(actor, [await findItem(name)])
    const untrained = skill.system.total.value - skill.system.advances.value
    if (value < untrained) {
        throw new Error(`"${actor.name}" cannot have ${name} ${value}: the characteristic alone gives ${untrained}`)
    }
    // Advances cost experience, which opens a dialog.
    await skill.update({ "system.advances.value": value - untrained }, { skipExperienceChecks: true })
}
