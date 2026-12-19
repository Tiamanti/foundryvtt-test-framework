import { spawn } from "node:child_process"
import { fileURLToPath } from "node:url"
import { request } from "node:http"
import { chromium } from "playwright"
import { waitForCondition } from "./helpers.mjs"
import { FoundryPageHelper } from "./page-helper.mjs"

export { FoundryPageHelper }

/**
 * Refuse to start while something else answers on the port. Otherwise the readiness check would accept
 * that server, and tests would run against whatever world the developer has open.
 */
async function assertPortFree(port) {
    const inUse = await new Promise(resolve => {
        const req = request({ host: "localhost", port, method: "HEAD", path: "/" }, () => resolve(true))
        req.on("error", () => resolve(false))
        req.end()
    })
    if (inUse) throw new Error(`Port ${port} is already in use, probably by your own Foundry. Close it or change foundryServerPort.`)
}

/**
 * Playwright-based test framework for Foundry VTT.
 *
 * Lifecycle:
 *   - Spawn the Foundry node server (`main.js --dataPath=...`)
 *   - Launch a persistent Chromium context (extensions only work in persistent mode)
 *     with the dice-override extension loaded
 *   - Navigate to localhost, log in as the configured user, wait for game.ready
 *
 * The class exposes the same surface as the previous puppeteer-based version
 * (clickInLastChatMessage, waitFor, executeInFoundry, queueDiceOverride, ...)
 * so test helpers don't need to change.
 *
 * When driven by `@playwright/test`, attach the framework's `page` to the test
 * by calling `fw.attachPage(testInfo.page)` — that lets the runner capture
 * traces/screenshots/videos for the page the test actually drives. For
 * standalone usage (no Playwright runner), `fw.page` is the page the framework
 * created.
 */
export class FoundryTestFramework extends FoundryPageHelper {
    constructor(config) {
        super(null)
        this.config = config
        this.serverProcess = null
        this.context = null
    }

    // -------------------------------------------------------------------------
    // Lifecycle
    // -------------------------------------------------------------------------

    async start() {
        // When `config.serverAlreadyRunning` is true (typically set by a Playwright
        // globalSetup that spawned Foundry once for the whole run), skip the
        // server spawn — just verify the server is reachable and proceed to the
        // browser. This keeps Foundry alive across worker restarts.
        if (!this.config.serverAlreadyRunning) {
            await this._spawnServer()
        }
        await this._waitForServerReady()
        await this._launchBrowser()
        await this._navigateAndWait()
        return this
    }

    async stop() {
        await this.context?.close().catch(() => {})
        this.context = null
        this.page = null

        if (this.serverProcess && !this.config.serverAlreadyRunning) {
            this.serverProcess.kill()
            this.serverProcess = null
        }
    }

    /**
     * Open a second Foundry session logged in as `userName` in an isolated browser context.
     *
     * When `config.diceOverrideExtensionPath` is set the session loads the dice-override
     * extension via a separate persistent profile (`chrome-profile-player/`) so extension-
     * dependent features (queueDiceOverride) work. Otherwise a plain headless context is used.
     *
     * Returns a FoundryPageHelper with the full helper API plus a `close()` method.
     *
     * @param {string} userName - Foundry display name of the user to log in as
     */
    async openAsUser(userName) {
        const port = this.config.foundryServerPort ?? 30000
        const { diceOverrideExtensionPath, headless } = this.config

        let context, browser = null

        if (diceOverrideExtensionPath) {
            // Extensions require a persistent context; use a dedicated player profile so
            // the cookie jar stays isolated from the primary GM session.
            const playerProfilePath = fileURLToPath(new URL("../chrome-profile-player", import.meta.url))
            context = await chromium.launchPersistentContext(playerProfilePath, {
                headless: headless === true ? "new" : false,
                viewport: null,
                args: [
                    `--disable-extensions-except=${diceOverrideExtensionPath}`,
                    `--load-extension=${diceOverrideExtensionPath}`,
                ],
            })
        } else {
            browser = await chromium.launch({ headless: true })
            context = await browser.newContext()
        }

        // Reuse the first open page (persistent context may already have one).
        const pages = context.pages()
        for (const p of pages.slice(1)) await p.close().catch(() => {})
        const page = pages[0] ?? await context.newPage()

        await page.goto(`http://localhost:${port}`, { waitUntil: "networkidle" })

        const hasLoginForm = await page.locator('select[name="userid"]').count().then(c => c > 0, () => false)
        if (hasLoginForm) {
            const found = await page.evaluate((name) => {
                const sel = document.querySelector('select[name="userid"]')
                if (!sel) return false
                const opt = Array.from(sel.options).find(o => o.text === name)
                if (!opt) return false
                sel.value = opt.value
                sel.dispatchEvent(new Event("change", { bubbles: true }))
                return true
            }, userName)

            if (!found) throw new Error(`openAsUser: user "${userName}" not found in Foundry login`)

            await page.evaluate(() => {
                const btn = Array.from(document.querySelectorAll("button"))
                    .find(b => b.textContent.trim() === "Join Game Session")
                btn?.click()
            })

            await new Promise(r => setTimeout(r, 3000))
        }

        await waitForCondition(page, () => typeof game !== "undefined" && game?.ready === true, 60000, 1000)

        return new FoundryPageHelper(page, async () => {
            await context.close().catch(() => {})
            await browser?.close().catch(() => {})
        })
    }

    // -------------------------------------------------------------------------
    // Static helpers — usable from Playwright globalSetup so the Foundry
    // server can outlive worker restarts.
    // -------------------------------------------------------------------------

    /**
     * Spawn a Foundry node server and wait until it responds on HTTP.
     * Returns an opaque handle; pass it to `FoundryTestFramework.stopServer`.
     */
    static async startServer(config) {
        const { foundryNodePath, testDataPath, foundryServerPort = 30000, world } = config
        await assertPortFree(foundryServerPort)
        const args = ["main.js", `--dataPath=${testDataPath}`]
        if (foundryServerPort !== 30000) args.push(`--port=${foundryServerPort}`)
        if (world) args.push(`--world=${world}`)

        console.log(`[foundryvtt-test-framework] Starting Foundry server on port ${foundryServerPort}...`)
        const proc = spawn("node", args, {
            cwd: foundryNodePath,
            stdio: ["ignore", "pipe", "pipe"],
        })
        proc.stdout.on("data", d => process.stdout.write(`[foundry] ${d}`))
        proc.stderr.on("data", d => process.stderr.write(`[foundry] ${d}`))
        proc.on("error", err => { throw new Error(`Foundry server failed to start: ${err.message}`) })

        const timeout = config.serverReadyTimeout ?? 30000
        const deadline = Date.now() + timeout
        while (Date.now() < deadline) {
            const ok = await new Promise(resolve => {
                const req = request({ host: "localhost", port: foundryServerPort, method: "HEAD", path: "/" }, res => {
                    resolve(res.statusCode < 500)
                })
                req.on("error", () => resolve(false))
                req.end()
            })
            if (ok) {
                console.log("[foundryvtt-test-framework] Foundry server ready.")
                return { proc, port: foundryServerPort }
            }
            await new Promise(r => setTimeout(r, 500))
        }
        proc.kill()
        throw new Error(`Foundry server did not become ready within ${timeout}ms`)
    }

    /** Stop a server previously started by `startServer`. */
    static async stopServer(handle) {
        if (!handle?.proc) return
        handle.proc.kill()
    }

    // -------------------------------------------------------------------------
    // Internal
    // -------------------------------------------------------------------------

    async _spawnServer() {
        const { foundryNodePath, testDataPath, foundryServerPort } = this.config
        await assertPortFree(foundryServerPort ?? 30000)
        const args = ["main.js", `--dataPath=${testDataPath}`]
        if (foundryServerPort !== 30000) args.push(`--port=${foundryServerPort}`)
        if (this.config.world) args.push(`--world=${this.config.world}`)

        console.log(`[foundryvtt-test-framework] Starting Foundry server on port ${foundryServerPort ?? 30000}...`)
        this.serverProcess = spawn("node", args, {
            cwd: foundryNodePath,
            stdio: ["ignore", "pipe", "pipe"],
        })

        this.serverProcess.stdout.on("data", d => process.stdout.write(`[foundry] ${d}`))
        this.serverProcess.stderr.on("data", d => process.stderr.write(`[foundry] ${d}`))
        this.serverProcess.on("error", err => { throw new Error(`Foundry server failed to start: ${err.message}`) })
    }

    async _waitForServerReady() {
        const port = this.config.foundryServerPort ?? 30000
        const timeout = this.config.serverReadyTimeout ?? 30000
        const deadline = Date.now() + timeout

        while (Date.now() < deadline) {
            const ok = await new Promise(resolve => {
                const req = request({ host: "localhost", port, method: "HEAD", path: "/" }, res => {
                    resolve(res.statusCode < 500)
                })
                req.on("error", () => resolve(false))
                req.end()
            })
            if (ok) {
                console.log("[foundryvtt-test-framework] Foundry server ready.")
                return
            }
            await new Promise(r => setTimeout(r, 500))
        }
        throw new Error(`Foundry server did not become ready within ${timeout}ms`)
    }

    async _launchBrowser() {
        const { diceOverrideExtensionPath, headless } = this.config
        const chromeProfilePath = fileURLToPath(new URL("../chrome-profile", import.meta.url))

        console.log("[foundryvtt-test-framework] Launching browser...")
        this.context = await chromium.launchPersistentContext(chromeProfilePath, {
            // Chromium extensions only load in headed mode under a persistent context.
            // If the caller asks for headless, Playwright supports the new `--headless=new`
            // channel which does load extensions; expose it via headless: "new".
            headless: headless === true ? "new" : false,
            viewport: null,
            args: [
                `--disable-extensions-except=${diceOverrideExtensionPath}`,
                `--load-extension=${diceOverrideExtensionPath}`,
                "--window-size=1920,1080",
            ],
        })
    }

    async _navigateAndWait() {
        const port = this.config.foundryServerPort ?? 30000
        const pages = this.context.pages()
        for (const p of pages.slice(1)) await p.close().catch(() => {})
        this.page = pages[0] ?? await this.context.newPage()

        console.log("[foundryvtt-test-framework] Navigating to Foundry...")
        await this.page.goto(`http://localhost:${port}`, { waitUntil: "networkidle" })
        await this._login()
        await this.waitForFoundryReady()
        console.log("[foundryvtt-test-framework] Foundry ready.")
    }

    async _login() {
        const loginUser = this.config.loginUser ?? "Gamemaster"

        const hasLoginForm = await this.page.locator('select[name="userid"]').count()
            .then(c => c > 0, () => false)
        if (!hasLoginForm) {
            console.log("[foundryvtt-test-framework] No login form — assuming session already active.")
            return
        }

        console.log(`[foundryvtt-test-framework] Logging in as "${loginUser}"...`)

        const found = await this.page.evaluate((userName) => {
            const sel = document.querySelector('select[name="userid"]')
            const opt = Array.from(sel.options).find(o => o.text === userName)
            if (!opt) return false
            sel.value = opt.value
            sel.dispatchEvent(new Event("change", { bubbles: true }))
            return true
        }, loginUser)

        if (!found) throw new Error(`[foundryvtt-test-framework] User "${loginUser}" not found in login select`)

        await this.page.evaluate(() => {
            const btn = Array.from(document.querySelectorAll("button"))
                .find(b => b.textContent.trim() === "Join Game Session")
            btn?.click()
        })

        await new Promise(r => setTimeout(r, 3000))
    }
}
