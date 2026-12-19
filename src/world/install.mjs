import { spawnSync } from "node:child_process"
import { createWriteStream, existsSync } from "node:fs"
import { cp, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { Readable } from "node:stream"
import { pipeline } from "node:stream/promises"
import AdmZip from "adm-zip"
import { findManifest, fingerprint, getFoundryDownload, getPremiumDownload } from "./foundry-api.mjs"

/**
 * Downloads live outside any repository: they contain licensed software and paid content,
 * and several projects can share them.
 */
export const CACHE_DIR = process.env.FOUNDRY_TEST_CACHE ?? join(homedir(), ".cache", "foundryvtt-test-framework")

const readJson = path => readFile(path, "utf8").then(JSON.parse)
const packageDir = (dataPath, type, id) => join(dataPath, "Data", `${type}s`, id)

/** @returns {Promise<string>} folder containing Foundry's main.js */
export async function installFoundry(license, version) {
    const own = process.env.FOUNDRY_NODE_PATH
    if (own) {
        const { release } = await readJson(join(own, "package.json"))
        const found = `${release.generation}.${release.build}`
        if (found === version) return resolve(own)
        console.log(`FOUNDRY_NODE_PATH holds Foundry ${found}, but the test config asks for ${version}, so that version is used instead.`)
    }
    const dir = join(CACHE_DIR, "foundry", version)
    if (!existsSync(dir)) {
        console.log(`Downloading Foundry ${version}...`)
        await download(await getFoundryDownload(license, version), dir)
    }
    return dir
}

/**
 * Make sure the given version of a package is in the data folder.
 * @param {"system" | "module"} type
 * @returns {Promise<object>} the package manifest
 */
export async function installPackage(license, type, { id, version }, { dataPath, manifests, foundryVersion }) {
    const target = packageDir(dataPath, type, id)
    const manifestPath = join(target, `${type}.json`)
    const installed = await readJson(manifestPath).catch(() => null)
    if (installed?.version === version) return installed

    const cached = await cachePackage(license, type, { id, version }, { manifests, foundryVersion })
    const found = (await readJson(join(cached, `${type}.json`))).version
    if (found !== version) {
        await rm(cached, { recursive: true, force: true })
        throw new Error(`The download of ${id} ${version} contains version ${found}`)
    }
    await rm(target, { recursive: true, force: true })
    await cp(cached, target, { recursive: true })
    return readJson(manifestPath)
}

/** @returns {Promise<string>} folder holding the unpacked package */
async function cachePackage(license, type, { id, version }, { manifests, foundryVersion }) {
    const dir = join(CACHE_DIR, "packages", type, id, version)
    // Premium packages are signed for one licence.
    const premiumDir = `${dir}-${fingerprint(license.license)}`
    if (existsSync(premiumDir)) return premiumDir
    if (existsSync(dir)) return dir

    console.log(`Downloading ${id} ${version}...`)
    const manifestFile = `${type}.json`
    const manifestUrl = manifests[id] ?? await findManifest(license, type, id, foundryVersion)
    if (!manifestUrl) throw new Error(`"${id}" is not listed on foundryvtt.com. Add its manifest URL to "manifests" in the test config.`)
    const latest = await fetchManifest(manifestUrl)
    if (!latest) throw new Error(`Could not read the manifest of "${id}" at ${manifestUrl}`)

    if (latest.protected) {
        const premium = await getPremiumDownload(license, type, { id, version })
        await download(premium.download, premiumDir, manifestFile, root =>
            writeFile(join(root, "signature.json"), JSON.stringify(premium.signature, null, 2)))
        return premiumDir
    }
    const manifest = latest.version === version ? latest : await findRelease(manifestUrl, version)
    if (!manifest) {
        throw new Error(`Could not find ${id} ${version} (latest is ${latest.version}). Add the URL of that version's manifest to "manifests" in the test config.`)
    }
    await download(manifest.download, dir, manifestFile)
    return dir
}

/** Build a module from local sources, so tests always run against the current code. */
export async function installLocalModule({ id, path, build }, { dataPath, configDir }) {
    const source = resolve(configDir, path)
    const target = packageDir(dataPath, "module", id)
    await rm(target, { recursive: true, force: true })
    await mkdir(target, { recursive: true })
    if (build) {
        const { status, stdout, stderr } = spawnSync(build, {
            cwd: source, shell: true, encoding: "utf8", env: { ...process.env, FOUNDRY_MODULE_OUT: target },
        })
        if (status !== 0) throw new Error(`Building ${id} with "${build}" failed:\n${stdout}${stderr}`)
        if (!existsSync(join(target, "module.json"))) {
            throw new Error(`"${build}" did not write module.json to $FOUNDRY_MODULE_OUT. The build of ${id} must output there when it is set.`)
        }
    } else {
        const skipped = /[\\/](node_modules|\.git|\.foundry-test)([\\/]|$)/
        await cp(source, target, { recursive: true, filter: file => !skipped.test(file.slice(source.length)) })
    }
    return readJson(join(target, "module.json"))
}

/** @returns {Promise<object | null>} null when it cannot be read */
export async function fetchManifest(url, timeout = 15_000) {
    return fetch(url, { signal: AbortSignal.timeout(timeout) }).then(r => r.ok ? r.json() : null).catch(() => null)
}

/** Find another release of a package hosted on GitHub. Releases are tagged with the version, with or without "v". */
async function findRelease(manifestUrl, version) {
    for (const tag of [version, `v${version}`]) {
        const manifest = await fetchManifest(manifestUrl.replace(/\/releases\/(latest\/download|download\/[^/]+)\//, `/releases/download/${tag}/`))
        if (manifest?.version === version) return manifest
    }
    return null
}

/**
 * Download and unpack a zip. The folder only appears once complete, so an interrupted download is retried.
 * @param {string} [rootFile] - file marking the root of the content, as some archives wrap it in a folder
 * @param {(root: string) => Promise<void>} [finish] - last changes before the folder becomes visible
 */
async function download(url, dir, rootFile, finish) {
    const temp = `${dir}.tmp-${process.pid}`
    const zip = `${temp}.zip`
    await mkdir(dirname(dir), { recursive: true })
    try {
        const response = await fetch(url)
        if (!response.ok) throw new Error(`Download failed with HTTP ${response.status}: ${new URL(url).pathname}`)
        await pipeline(Readable.fromWeb(response.body), createWriteStream(zip))
        new AdmZip(zip).extractAllTo(temp, true)
        const root = rootFile ? await findRoot(temp, rootFile) : temp
        await finish?.(root)
        await rename(root, dir)
    } finally {
        await rm(zip, { force: true })
        await rm(temp, { recursive: true, force: true })
    }
}

async function findRoot(dir, file) {
    if (existsSync(join(dir, file))) return dir
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.isDirectory() && existsSync(join(dir, entry.name, file))) return join(dir, entry.name)
    }
    throw new Error(`The downloaded archive does not contain ${file}`)
}
