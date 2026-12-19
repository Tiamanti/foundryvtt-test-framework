import { spawn } from "node:child_process"
import { createWriteStream } from "node:fs"
import { access, cp, mkdir, rm, stat } from "node:fs/promises"
import { createServer } from "node:net"
import { join } from "node:path"

// Foundry refreshes its lock while running and treats one older than this as abandoned.
const LOCK_STALE_MS = 10_000

const sleep = ms => new Promise(r => setTimeout(r, ms))
const exists = p => access(p).then(() => true, () => false)

/**
 * Start a Foundry server for headless clients.
 *
 * Always listens on a free port, so it can never reach (or be mistaken for) a Foundry
 * the developer has open. The world is restored from a pristine snapshot on every start,
 * so state saved by one run cannot leak into the next.
 *
 * @param {object} config - the same config object used by FoundryTestFramework
 * @param {object} [options]
 * @param {boolean} [options.restoreWorld=true]
 * @returns {Promise<{ baseUrl: string, stop: () => Promise<void> }>}
 */
export async function startHeadlessServer(config, { restoreWorld = true } = {}) {
    const { foundryNodePath, testDataPath, world, serverReadyTimeout = 30000 } = config
    if (!world) throw new Error("startHeadlessServer: config.world is required")

    const lockPath = join(testDataPath, "Config", "options.json.lock")
    await waitForLockRelease(lockPath, testDataPath)
    if (restoreWorld) await restorePristineWorld(testDataPath, world)

    const port = await findFreePort()
    const baseUrl = `http://localhost:${port}`
    const logPath = join(testDataPath, "Logs", "headless-server.log")
    await mkdir(join(testDataPath, "Logs"), { recursive: true })
    const log = createWriteStream(logPath)

    const proc = spawn("node", [
        "main.js", `--dataPath=${testDataPath}`, `--port=${port}`, `--world=${world}`, "--noupnp", "--noipdiscovery",
    ], { cwd: foundryNodePath, stdio: ["ignore", "pipe", "pipe"] })
    proc.stdout.pipe(log, { end: false })
    proc.stderr.pipe(log, { end: false })

    let exited = false
    const exit = new Promise(resolve => {
        proc.once("exit", () => { exited = true; resolve() })
        proc.once("error", () => { exited = true; resolve() })
    })
    const killOnExit = () => proc.kill()
    process.once("exit", killOnExit)

    const stop = async () => {
        process.off("exit", killOnExit)
        if (!exited) proc.kill()
        await exit
        log.end()
        // A killed server cannot release its own lock, which would block the next run for 10 seconds.
        await rm(lockPath, { recursive: true, force: true })
    }

    const deadline = Date.now() + serverReadyTimeout
    while (Date.now() < deadline && !exited) {
        const status = await fetch(`${baseUrl}/api/status`).then(r => r.json(), () => null)
        if (status?.active) return { baseUrl, stop }
        await sleep(50)
    }
    const reason = exited ? "exited during startup" : `did not launch world "${world}" within ${serverReadyTimeout}ms`
    await stop()
    throw new Error(`Foundry server ${reason}. See ${logPath}`)
}

async function waitForLockRelease(lockPath, testDataPath) {
    const deadline = Date.now() + LOCK_STALE_MS + 2000
    while (Date.now() < deadline) {
        const lock = await stat(lockPath).catch(() => null)
        if (!lock || Date.now() - lock.mtimeMs > LOCK_STALE_MS) return
        await sleep(250)
    }
    throw new Error(`Another Foundry server is using ${testDataPath}. Stop it before running headless tests.`)
}

async function restorePristineWorld(testDataPath, world) {
    const live = join(testDataPath, "Data", "worlds", world)
    const pristine = join(testDataPath, "pristine-worlds", world)
    if (!(await exists(pristine))) {
        if (!(await exists(live))) throw new Error(`World "${world}" not found at ${live}. Run the setup script first.`)
        await cp(live, pristine, { recursive: true })
        return
    }
    await rm(live, { recursive: true, force: true })
    await cp(pristine, live, { recursive: true })
}

function findFreePort() {
    return new Promise((resolve, reject) => {
        const probe = createServer()
        probe.once("error", reject)
        probe.listen(0, () => {
            const { port } = probe.address()
            probe.close(() => resolve(port))
        })
    })
}
