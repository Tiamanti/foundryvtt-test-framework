import { dirname } from "node:path"
import { fileURLToPath } from "node:url"
import { SYSTEMS } from "./systems/index.mjs"

/**
 * @typedef {object} LocalModule
 * @property {string} id
 * @property {string} path - module folder, relative to the config file
 * @property {string} [build] - command that builds the module into $FOUNDRY_MODULE_OUT. Without it, `path` is copied as is.
 */

/**
 * Describe the world a test suite runs in. Everything is installed and created on demand.
 *
 * @param {string} configUrl - `import.meta.url` of the file calling this
 * @param {object} spec
 * @param {string} spec.foundry - Foundry version, e.g. "14.363"
 * @param {string} spec.world - world id
 * @param {string} spec.system - "id@version"
 * @param {(string | LocalModule)[]} [spec.modules] - "id@version", or a module built from local sources
 * @param {Record<string, string>} [spec.manifests] - manifest URLs of packages that cannot be found by id
 * @param {string[]} [spec.users] - names of player users. A Gamemaster always exists.
 * @param {object[]} [spec.actors] - actors made with the system's helpers; each gets a token on the test scene
 * @param {Record<string, unknown>} [spec.settings] - world settings by full key, e.g. { "wfrp4e.useGroupAdvantage": true }
 * @param {boolean} [spec.initialiseModules=true] - import the content of premium modules into the world
 * @param {string} [spec.projectDir] - where `.foundry-test/` is kept and `.env` is read from
 */
export function defineWorld(configUrl, spec) {
    for (const field of ["foundry", "world", "system"]) {
        if (!spec[field]) throw new Error(`defineWorld: "${field}" is required`)
    }
    const configDir = dirname(fileURLToPath(configUrl))
    const system = parsePackage(spec.system)
    if (!SYSTEMS[system.id]) {
        throw new Error(`System "${system.id}" is not supported by the test framework. Supported: ${Object.keys(SYSTEMS).join(", ")}`)
    }

    const users = spec.users ?? []
    const actors = spec.actors ?? []
    const names = new Set()
    for (const { name, owner } of actors) {
        if (names.has(name)) throw new Error(`defineWorld: two actors are named "${name}"`)
        names.add(name)
        if (owner && !users.includes(owner)) throw new Error(`defineWorld: "${name}" belongs to unknown user "${owner}"`)
    }

    return {
        manifests: {},
        settings: {},
        initialiseModules: true,
        projectDir: process.cwd(),
        ...spec,
        configDir, system, users, actors,
        modules: (spec.modules ?? []).map(m => typeof m === "string" ? parsePackage(m) : m),
    }
}

function parsePackage(text) {
    const [id, version] = text.split("@")
    if (!id || !version) throw new Error(`defineWorld: "${text}" must have the form "id@version"`)
    return { id, version }
}
