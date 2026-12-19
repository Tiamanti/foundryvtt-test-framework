import { characteristicData, findItem, loadFromCompendium } from "./warhammer.mjs"

export { fromCompendium, initialiseModules } from "./warhammer.mjs"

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

export async function createActor(definition, data) {
    const { kind, name, type, pack, source, move, characteristics = {}, skills = {}, items = [], fortune } = definition
    const known = Object.keys(game.wfrp4e.config.characteristics)
    const values = kind === "actor" ? { ...Object.fromEntries(known.map(key => [key, 20])), ...characteristics } : characteristics
    const system = { characteristics: characteristicData(name, values, known, "initial") }
    const set = (path, value) => foundry.utils.setProperty(system, path, value)
    if (kind === "actor") set("details.move.value", 4)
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
