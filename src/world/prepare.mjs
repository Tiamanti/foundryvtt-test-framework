import { fork } from "node:child_process"
import { existsSync } from "node:fs"
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { startHeadlessServer } from "../headless/server.mjs"
import { fingerprint, getLicense } from "./foundry-api.mjs"
import { CACHE_DIR, fetchManifest, installFoundry, installLocalModule, installPackage } from "./install.mjs"

const POPULATE_PROCESS = fileURLToPath(new URL("./populate-process.mjs", import.meta.url))

/** Increase when worlds built by an older framework version must not be reused. */
const BUILDER_VERSION = 1

/**
 * Install everything a world definition asks for and build the world, reusing whatever is already there.
 *
 * @param {ReturnType<import("./define.mjs").defineWorld>} spec
 * @returns {Promise<object>} config for startHeadlessServer, HeadlessFoundry and FoundryTestFramework
 */
export async function prepareWorld(spec) {
    const envFile = join(spec.projectDir, ".env")
    if (existsSync(envFile)) process.loadEnvFile(envFile)

    const dataPath = join(spec.projectDir, ".foundry-test")
    const license = await getLicense(CACHE_DIR)
    await mkdir(join(dataPath, "Config"), { recursive: true })
    await writeFile(join(dataPath, "Config", "license.json"), JSON.stringify(license, null, 2))

    const foundryNodePath = await installFoundry(license, spec.foundry)
    const options = { dataPath, manifests: spec.manifests, configDir: spec.configDir, foundryVersion: spec.foundry }
    const system = await installPackage(license, "system", spec.system, options)
    const released = []
    const local = []
    for (const module of spec.modules) {
        if (module.path) local.push(await installLocalModule(module, options))
        else released.push(await installPackage(license, "module", module, options))
    }
    const modules = [...released, ...local]
    assertDependencies([system, ...modules])
    await removeUnlisted(join(dataPath, "Data", "modules"), modules.map(m => m.id))
    await printOutdated([system, ...released])

    const config = {
        foundryNodePath,
        testDataPath: dataPath,
        world: spec.world,
        loginUser: "Gamemaster",
        diceOverrideExtensionPath: fileURLToPath(new URL("../../dice-override", import.meta.url)),
    }
    await buildWorld(spec, config, system, modules)
    return config
}

async function buildWorld(spec, config, system, modules) {
    const { world, users, actors, settings, initialiseModules } = spec
    const content = { world, users, actors, settings, initialiseModules, systemId: system.id, moduleIds: modules.map(m => m.id) }
    const versions = [spec.system, ...spec.modules].map(p => [p.id, p.version])
    const hash = fingerprint(JSON.stringify([BUILDER_VERSION, spec.foundry, versions, content]))

    const pristine = join(config.testDataPath, "pristine-worlds", world)
    const stamp = `${pristine}.hash`
    if (existsSync(pristine) && await readFile(stamp, "utf8").catch(() => null) === hash) return

    console.log(`Building world "${world}"...`)
    const live = join(config.testDataPath, "Data", "worlds", world)
    await rm(stamp, { force: true })
    await rm(pristine, { recursive: true, force: true })
    await rm(live, { recursive: true, force: true })
    for (const dir of ["data", "scenes"]) await mkdir(join(live, dir), { recursive: true })
    await writeFile(join(live, "world.json"), JSON.stringify({
        id: world, title: world, system: system.id, systemVersion: system.version, coreVersion: spec.foundry,
        compatibility: { minimum: spec.foundry.split(".")[0], verified: spec.foundry },
    }, null, 2))

    const server = await startHeadlessServer(config, { restoreWorld: false })
    try {
        await populate({ ...config, baseUrl: server.baseUrl }, content)
    } finally {
        await server.stop()
    }
    await cp(live, pristine, { recursive: true })
    await writeFile(stamp, hash)
}

/** Runs in a process of its own, because a Foundry client takes over the global scope. */
function populate(config, content) {
    return new Promise((resolve, reject) => {
        const child = fork(POPULATE_PROCESS, [], { execArgv: [] })
        child.once("message", ({ error }) => error ? reject(new Error(`Building the world failed: ${error}`)) : resolve())
        child.once("exit", code => reject(new Error(`Building the world failed: process exited with code ${code}`)))
        child.send({ config, content })
    })
}

function assertDependencies(packages) {
    const ids = new Set(packages.map(p => p.id))
    for (const { id, relationships } of packages) {
        for (const required of relationships?.requires ?? []) {
            if (!ids.has(required.id)) throw new Error(`"${id}" requires "${required.id}". Add "${required.id}@<version>" to "modules" in the test config.`)
        }
    }
}

async function removeUnlisted(dir, keep) {
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (entry.isDirectory() && !keep.includes(entry.name)) await rm(join(dir, entry.name), { recursive: true })
    }
}

/** Versions are pinned on purpose, so only tell. Being offline is fine. */
async function printOutdated(packages) {
    const latest = await Promise.all(packages.map(p => p.manifest ? fetchManifest(p.manifest, 3000) : null))
    const outdated = packages.flatMap(({ id, version }, i) =>
        latest[i]?.version && latest[i].version !== version ? `  ${id}  ${version} → ${latest[i].version}` : [])
    if (outdated.length) console.log(`Newer versions are available than the test config uses:\n${outdated.join("\n")}`)
}
