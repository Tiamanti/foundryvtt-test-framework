import { enableModules } from "../headless/client.mjs"
import { HeadlessFoundry } from "../headless/framework.mjs"
import { SYSTEMS } from "./systems/index.mjs"

// Child process of prepareWorld: fills an empty world through Foundry's own client, then exits.

const GRID = 100
const TOKENS_PER_ROW = 10
const TIMEOUT = 300_000

process.once("message", async ({ config, content }) => {
    // Systems like to ask questions while documents are created, and nobody is here to answer.
    setTimeout(() => {
        const windows = [...foundry.applications.instances.values()].filter(a => a.hasFrame).map(a => a.element)
            .concat(Object.values(ui.windows).map(a => a.element[0]))
            .map(e => e?.textContent.replace(/\s+/g, " ").trim().slice(0, 200))
        fail(`timed out after ${TIMEOUT / 1000}s. Open windows: ${windows.join(" | ") || "none"}`)
    }, TIMEOUT)
    try {
        await enableModules(config, content.moduleIds)
        const fw = await new HeadlessFoundry(config).start()
        await populate(fw, content)
        await fw.settle()
        // Foundry greets new worlds with chat messages.
        await ChatMessage.deleteDocuments([], { deleteAll: true })
        process.send({}, () => process.exit())
    } catch (error) {
        fail(error.stack)
    }
})

function fail(error) {
    process.send({ error }, () => process.exit(1))
}

async function populate(fw, { users, actors, settings, initialiseModules, systemId, moduleIds }) {
    const system = SYSTEMS[systemId]
    for (const [key, value] of Object.entries(settings)) {
        const [namespace, ...name] = key.split(".")
        await game.settings.set(namespace, name.join("."), value)
    }
    if (initialiseModules) await system.initialiseModules(fw, moduleIds)

    const created = await User.createDocuments(users.map(name => ({ name, role: CONST.USER_ROLES.PLAYER })))
    const userIds = Object.fromEntries(created.map(u => [u.name, u.id]))

    const scene = await Scene.create({ name: "Test Scene", width: 4000, height: 3000, tokenVision: false })
    await scene.activate()
    const tokens = []
    for (const definition of actors) {
        const owner = userIds[definition.owner]
        const actor = await system.createActor(definition, {
            name: definition.name,
            ownership: owner ? { [owner]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER } : {},
            prototypeToken: { name: definition.name, actorLink: true },
        })
        // Players without a character are asked to pick one on every login.
        if (owner && !game.users.get(owner).character) await game.users.get(owner).update({ character: actor.id })
        const i = tokens.length
        const position = { x: (5 + i % TOKENS_PER_ROW) * GRID, y: (5 + Math.floor(i / TOKENS_PER_ROW) * 2) * GRID }
        tokens.push((await actor.getTokenDocument(position, { parent: scene })).toObject())
    }
    await scene.createEmbeddedDocuments("Token", tokens)
}
