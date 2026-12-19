import { fork } from "node:child_process"
import { createWriteStream, mkdirSync, writeFileSync } from "node:fs"
import { dirname, isAbsolute, join } from "node:path"
import { fileURLToPath } from "node:url"
import { FoundryPageHelper } from "../page-helper.mjs"
import { bootClient } from "./client.mjs"

const PLAYER_PROCESS = fileURLToPath(new URL("./player-process.mjs", import.meta.url))

// Routine client output that would bury the test report. It still goes to the log file.
const NOISE = /^(Error: )?(Foundry VTT \||.*(is deprecated|Deprecated since|you are accessing|migrateData implementation))/is

/**
 * Runs Foundry's real client inside the current Node process, on a simulated DOM.
 *
 * Offers the same helpers as the Playwright-based FoundryTestFramework, so tests run on either.
 * Because tests share a process with Foundry, they can also use `game`, `document`, spies and
 * breakpoints directly. There is no canvas, layout or CSS: use the browser for those.
 */
export class HeadlessFoundry extends FoundryPageHelper {
    /**
     * @param {object} config - the same config object used by FoundryTestFramework, plus:
     * @param {string} config.baseUrl - address returned by startHeadlessServer
     */
    constructor(config) {
        super(createPage())
        this.config = config
        this.pollInterval = 5
    }

    async start() {
        const { baseUrl, loginUser = "Gamemaster", foundryNodePath, testDataPath, foundryReadyTimeout = 60000 } = this.config
        this._redirectLogs(join(testDataPath, "Logs", `headless-${loginUser}.log`))
        this._restoreConsole = muteConsole(() => true, this._log)
        try {
            this._client = await bootClient({
                baseUrl, foundryNodePath, testDataPath,
                userName: loginUser,
                readyTimeout: foundryReadyTimeout,
                onError: error => console.error(error),
            })
        } finally {
            this._restoreConsole()
        }
        this._restoreConsole = muteConsole(text => NOISE.test(text), this._log)

        this._lastMutation = 0
        new MutationObserver(() => { this._lastMutation = performance.now() })
            .observe(document, { subtree: true, childList: true, attributes: true, characterData: true })
        // Imported late: it inspects the global window when it loads.
        const { userEvent } = await import("@testing-library/user-event")
        this._user = userEvent.setup({ document })
        await this.openChat()
        return this
    }

    async stop() {
        this._client?.disconnect()
        this._restoreConsole?.()
        this._logStream?.end()
    }

    /** A `@testing-library/user-event` session: realistic clicks, typing and keyboard navigation. */
    get user() {
        return this._user
    }

    /**
     * Wait until Foundry has nothing left to do: no server request in flight and an unchanging DOM.
     * This replaces fixed sleeps after user actions.
     */
    async settle({ quiet = 12, timeout = 3000 } = {}) {
        const deadline = performance.now() + timeout
        this._lastMutation = performance.now()
        while (performance.now() < deadline) {
            await new Promise(r => setTimeout(r, 2))
            if (this._client.pending() > 0) this._lastMutation = performance.now()
            else if (performance.now() - this._lastMutation >= quiet) return
        }
    }

    /** Wait for an element to appear and return it. Only usable in the process running Foundry. */
    async waitForElement(selector) {
        return this.page.waitForSelector(selector)
    }

    async openChat() {
        ui.sidebar.expand()
        ui.sidebar.changeTab("chat", "primary")
        await this._pause()
    }

    async clearChat() {
        window.__diceOverrideQueue.length = 0
        await ChatMessage.deleteDocuments([], { deleteAll: true })
        await this._pause()
    }

    async sendChatCommand(text) {
        // The chat editor submits its content as a paragraph, and command patterns rely on that.
        await ui.chat.processMessage(`<p>${text}</p>`)
    }

    async rightClickLastChatMessage(itemText) {
        const messages = document.querySelectorAll(".chat-scroll li.chat-message")
        await this._clickContextItem([...messages].at(-1), itemText)
    }

    async rightClickLastChatMessageContaining(containerSel, itemText) {
        const messages = [...document.querySelectorAll(".chat-scroll li.chat-message")]
        await this._clickContextItem(messages.findLast(m => m.querySelector(`.message-content ${containerSel}`)), itemText)
    }

    async _clickContextItem(message, itemText) {
        if (!message) throw new Error("rightClickLastChatMessage: no matching chat message found")
        message.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }))
        await this._pause()
        const items = [...document.querySelectorAll("nav#context-menu li.context-item")]
        const labels = items.map(li => li.querySelector("span")?.textContent.trim())
        const item = items[labels.indexOf(itemText)]
        if (!item) throw new Error(`rightClickLastChatMessage: "${itemText}" not found. Menu has: ${labels.join(", ") || "nothing"}`)
        item.click()
        await this._pause()
    }

    /** There is nothing to photograph, so save the current HTML instead. */
    async screenshot(filename) {
        const base = isAbsolute(filename) ? filename : join(this.config.testDataPath, "screenshots", filename)
        const path = base.replace(/(\.\w+)?$/, ".html")
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, document.documentElement.outerHTML)
        return path
    }

    /** Log in a second user. Foundry is a singleton, so every user needs a process of their own. */
    async openAsUser(userName) {
        const child = fork(PLAYER_PROCESS, [], { execArgv: [], stdio: "ignore" })
        const calls = new Map()
        let nextId = 0
        child.on("message", ({ id, result, error }) => {
            const { resolve, reject } = calls.get(id)
            calls.delete(id)
            error ? reject(Object.assign(new Error(`[${userName}] ${error.message}`), { stack: error.stack })) : resolve(result)
        })
        child.on("exit", () => {
            for (const { reject } of calls.values()) reject(new Error(`[${userName}] session ended unexpectedly`))
            calls.clear()
        })
        const call = (method, ...args) => new Promise((resolve, reject) => {
            const id = nextId++
            calls.set(id, { resolve, reject })
            child.send({ id, method, args: args.map(a => typeof a === "function" ? { __fn: a.toString() } : a) })
        })

        const close = async () => {
            if (child.exitCode !== null || child.signalCode !== null) return
            const exited = new Promise(r => child.once("exit", r))
            child.kill()
            await exited
        }
        try {
            await call("start", { ...this.config, loginUser: userName })
        } catch (error) {
            await close()
            throw error
        }
        return new Proxy({ close, config: this.config }, {
            get: (target, name) => {
                if (name in target) return target[name]
                if (typeof HeadlessFoundry.prototype[name] === "function") return (...args) => call(name, ...args)
            },
        })
    }

    _pause() {
        return this.settle()
    }

    _redirectLogs(path) {
        mkdirSync(dirname(path), { recursive: true })
        this._logStream = createWriteStream(path)
        this._log = text => this._logStream.write(`${text}\n`)
    }
}

/** The slice of Playwright's Page that FoundryPageHelper uses, backed by the in-process document. */
function createPage() {
    const find = async selector => {
        const deadline = performance.now() + 10000
        for (;;) {
            const element = document.querySelector(selector)
            if (element) return element
            if (performance.now() > deadline) throw new Error(`"${selector}" did not appear within 10000ms`)
            await new Promise(r => setTimeout(r, 2))
        }
    }
    return {
        // Copy results the way a browser bridge would, so tests behave the same in both modes.
        evaluate: async (fn, arg) => {
            const result = await fn(arg)
            return result === undefined ? undefined : JSON.parse(JSON.stringify(result))
        },
        waitForSelector: find,
        click: async selector => (await find(selector)).click(),
    }
}

function muteConsole(isMuted, log) {
    const originals = {}
    for (const level of ["log", "info", "debug", "warn", "error"]) {
        const original = originals[level] = console[level]
        console[level] = (...args) => {
            const text = args.map(a => a instanceof Error ? `${a.stack}` : String(a)).join(" ")
            log(`[${level}] ${text}`)
            if (!isMuted(text)) original.apply(console, args)
        }
    }
    return () => Object.assign(console, originals)
}
