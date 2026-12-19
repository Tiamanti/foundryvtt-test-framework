import { createHash } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { hostname } from "node:os"
import { dirname, join } from "node:path"

// The web service behind Foundry's own updater and package installer. It is not publicly documented,
// so if one of these calls starts failing, compare with dist/core/{license,update}.mjs and
// dist/packages/package.mjs of a current Foundry release.
const LICENSE_API = "https://api.foundryvtt.com/_api/license"
const PACKAGES_API = "https://foundryvtt.com/_api/packages"
const EULA_VERSION = "11.293"

/**
 * The key Foundry's own server identifies itself with. It is Foundry's, so it is not distributed here:
 * it comes from the environment, or from a copy of Foundry the user already has.
 */
async function getApiKey() {
    if (process.env.FOUNDRY_API_KEY) return process.env.FOUNDRY_API_KEY.trim()
    const local = process.env.FOUNDRY_NODE_PATH
    if (!local) {
        throw new Error("Downloading from Foundry needs its API key. Set FOUNDRY_NODE_PATH to a local copy of Foundry to read it from there, or set FOUNDRY_API_KEY.")
    }
    const file = join(local, "dist", "core", "license.mjs")
    const source = await readFile(file, "utf8").catch(() => {
        throw new Error(`FOUNDRY_NODE_PATH does not point to a copy of Foundry: ${file} does not exist`)
    })
    const key = source.match(/LICENSE_API_KEY\s*=\s*["']([^"']+)["']/)?.[1]
    if (!key) throw new Error(`No API key was found in ${file}. Set FOUNDRY_API_KEY instead.`)
    return key
}

async function post(url, body) {
    const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `APIKey:${await getApiKey()}` },
        body: JSON.stringify(body),
    })
    const result = await response.json().catch(() => null)
    if (!response.ok || !result || result.status === "error" || result.error) {
        const reason = result?.message ?? result?.error?.message ?? `HTTP ${response.status}`
        throw new Error(`Foundry refused ${new URL(url).pathname}: ${reason}`)
    }
    return result
}

/** Short, irreversible id, so that licence keys never end up in file names. */
export const fingerprint = text => createHash("sha256").update(text).digest("hex").slice(0, 12)

/**
 * Get a signed licence for this machine. Signatures are bound to the hostname, so one is kept per host.
 * @returns {Promise<object>} the content of Foundry's license.json
 */
export async function getLicense(cacheDir) {
    const key = process.env.FOUNDRY_LICENSE_KEY?.replace(/-/g, "").trim()
    if (!key) throw new Error("FOUNDRY_LICENSE_KEY is not set. Put it in .env, or in the repository secrets on GitHub.")
    if (!/^[A-Z0-9]{24}$/.test(key)) throw new Error("FOUNDRY_LICENSE_KEY is not a valid licence key (expected 24 letters and digits).")

    // Foundry identifies a host by its name with non-ASCII characters replaced.
    const host = hostname().replace(/[^\x00-\x7F]/g, "?")
    const path = join(cacheDir, "licenses", `${fingerprint(host + key)}.json`)
    const cached = await readFile(path, "utf8").then(JSON.parse, () => null)
    if (cached?.version === EULA_VERSION) return cached

    if (process.env.FOUNDRY_ACCEPT_EULA !== "yes") {
        throw new Error("Signing the licence accepts the Foundry VTT License Agreement (https://foundryvtt.com/article/license/). Set FOUNDRY_ACCEPT_EULA=yes if you accept it.")
    }
    const { signature } = await post(`${LICENSE_API}/sign/`, { host, license: key, version: EULA_VERSION })
    const license = { host, license: key, version: EULA_VERSION, time: new Date(), signature }
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, JSON.stringify(license, null, 2))
    return license
}

export async function getFoundryDownload(license, version) {
    const [generation, build] = version.split(".").map(Number)
    return (await post(`${LICENSE_API}/download/`, { generation, build, license })).download
}

/** Premium packages are downloaded per version and come with a signature Foundry checks on launch. */
export async function getPremiumDownload(license, type, { id, version }) {
    const { download, key, signature, signatureV2 } = await post(`${PACKAGES_API}/auth`, { type, name: id, version, license })
    return { download, signature: signatureV2 ? { key, package: id, signature: signatureV2 } : { key, signature } }
}

/** @returns {Promise<string | undefined>} URL of the latest manifest of a package listed on foundryvtt.com */
export async function findManifest(license, type, id, foundryVersion) {
    const { packages } = await post(`${PACKAGES_API}/get`, { type, version: foundryVersion, license })
    return packages.find(p => p.name === id)?.version.manifest
}
