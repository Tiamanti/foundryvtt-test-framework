import { characteristicData, findItem, loadFromCompendium } from "./warhammer.mjs"

export { fromCompendium, initialiseModules } from "./warhammer.mjs"

/**
 * A player character. Characteristics default to 20.
 *
 * @param {string} name
 * @param {object} [options]
 * @param {Record<string, number>} [options.characteristics] - e.g. { ws: 40, per: 35 }
 * @param {Record<string, number>} [options.skills] - final values of skills and specialisations, e.g.
 *   { Awareness: 45, "Melee (One-handed)": 50 }. Each advance adds 5, so a value must be that of the
 *   characteristic (or of the skill, for a specialisation) plus a multiple of 5.
 * @param {string[]} [options.items] - names of weapons, talents, powers... from the installed compendiums
 * @param {string} [options.owner] - user owning this actor; their first one becomes their assigned character
 */
export const character = (name, options = {}) => ({ kind: "actor", type: "character", name, ...options })

/** An NPC, with the same options as a character. */
export const npc = (name, options = {}) => ({ kind: "actor", type: "npc", name, ...options })

/** A familiar, with the same options as a character. */
export const familiar = (name, options = {}) => ({ kind: "actor", type: "familiar", name, ...options })

// Otherwise the system asks about unmet requirements, origins and duties.
const NO_QUESTIONS = { skipRequirement: true, skipOrigin: true, skipFaction: true }

export async function createActor(definition, data) {
    const { kind, name, type, pack, source, characteristics = {}, skills = {}, items = [] } = definition
    const known = Object.keys(game.impmal.config.characteristics)
    const system = { characteristics: characteristicData(name, characteristics, known, "starting") }
    const base = kind === "compendium" ? await loadFromCompendium(pack, source) : { type }
    const actor = await Actor.create(foundry.utils.mergeObject(base, { ...data, system }))

    for (const item of items) await addItem(actor, await findItem(item))
    // Specialisations build on their skill, so skills go first.
    const parsed = Object.entries(skills).map(([label, value]) => ({ label, value, ...parseSkill(actor, label) }))
    for (const skill of parsed.filter(s => !s.specialisation)) await setSkill(actor, skill)
    for (const skill of parsed.filter(s => s.specialisation)) await setSpecialisation(actor, skill)
    return actor
}

/** Add an item as it is, without the scripts that run once when it is gained. Those ask for choices, such as a psyker's first power. */
async function addItem(actor, item) {
    const effects = CONFIG.ActiveEffect.documentClass.prototype
    const { handleImmediateScripts } = effects
    effects.handleImmediateScripts = async () => true
    try {
        return (await actor.createEmbeddedDocuments("Item", [item], NO_QUESTIONS))[0]
    } finally {
        effects.handleImmediateScripts = handleImmediateScripts
    }
}

/** "Melee (One-handed)" → { key: "melee", specialisation: "One-handed" } */
function parseSkill(actor, label) {
    const [, skill, specialisation] = label.match(/^(.+?)(?: \((.+)\))?$/)
    const names = Object.entries(game.impmal.config.skills).map(([key, name]) => [key, game.i18n.localize(name)])
    const key = names.find(([, name]) => name === skill)?.[0]
    if (!key) throw new Error(`"${actor.name}" has unknown skill "${skill}". Known: ${names.map(([, name]) => name).join(", ")}`)
    return { key, specialisation }
}

async function setSkill(actor, { key, label, value }) {
    const { total, advances } = actor.system.skills[key]
    await actor.update({ [`system.skills.${key}.advances`]: advancesFor(actor, label, value, total - 5 * advances) })
}

async function setSpecialisation(actor, { key, specialisation, label, value }) {
    const item = actor.system.findSpecialisation(key, specialisation) ?? await addItem(actor, await findItem(
        specialisation, i => i.type === "specialisation" && i.system.skill === key, `Specialisation "${label}"`))
    await item.update({ "system.advances": advancesFor(actor, label, value, actor.system.skills[key].total) })
}

function advancesFor(actor, label, value, untrained) {
    const advances = (value - untrained) / 5
    if (!Number.isInteger(advances) || advances < 0) {
        throw new Error(`"${actor.name}" cannot have ${label} ${value}: it must be ${untrained} plus a multiple of 5`)
    }
    return advances
}
