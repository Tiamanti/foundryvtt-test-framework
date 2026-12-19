import { waitForCondition, takeScreenshot, buildEvaluator } from "./helpers.mjs"

/**
 * All page-bound test helpers, decoupled from the server/browser lifecycle.
 * Used directly by FoundryTestFramework (via inheritance) and returned by
 * openAsUser() for secondary browser sessions.
 */
export class FoundryPageHelper {
    constructor(page, closeCallback = null) {
        this.page = page
        this._closeCallback = closeCallback
        this.pollInterval = 500
    }

    async close() {
        await this._closeCallback?.()
    }

    // -------------------------------------------------------------------------
    // Test helpers
    // -------------------------------------------------------------------------

    /** Execute fn in the Foundry page context. Variadic args are spread back into fn inside the page. */
    async executeInFoundry(fn, ...args) {
        return buildEvaluator(fn, args)(this.page)
    }

    /**
     * Push a dice override onto the extension queue.
     * The next roll matching faces/count will return the given value instead of a random result.
     * @param {number} faces
     * @param {number} count
     * @param {number} value
     */
    async queueDiceOverride(faces, count, value) {
        await this.page.evaluate(({ f, c, v }) => {
            window.__diceOverrideQueue.push({ faces: f, number: c, value: v, consumed: false })
        }, { f: faces, c: count, v: value })
    }

    /**
     * Wait until a chat message matching matcher appears.
     * matcher is serialized to a string and reconstructed in the page.
     */
    async waitForChatMessage(matcher, timeout = 10000) {
        const matcherStr = matcher.toString()
        await waitForCondition(
            this.page,
            ({ matcherStr }) => {
                const matcher = (0, eval)("(" + matcherStr + ")")
                const messages = game.messages?.contents ?? []
                return messages.some(m => matcher(m)) ? true : null
            },
            timeout,
            this.pollInterval,
            { matcherStr }
        )
    }

    /**
     * Poll a browser-side predicate until it returns a truthy value, then return that value.
     * Extra args (after timeout) are forwarded into the page context.
     */
    async waitFor(fn, timeout = 10000, ...args) {
        const result = await waitForCondition(this.page, fn, timeout, this.pollInterval, ...args)
        if (result === null || result === undefined) throw new Error(`waitFor: condition not met within ${timeout}ms`)
        return result
    }

    async waitForSelector(selector, timeout = 10000) {
        await this.waitFor((sel) => document.querySelector(sel) ? true : null, timeout, selector)
    }

    async waitForNoSelector(selector, timeout = 10000) {
        await this.waitFor((sel) => !document.querySelector(sel) ? true : null, timeout, selector)
    }

    async waitForSelectorCount(selector, count, timeout = 10000) {
        await this.waitFor(
            ({ sel, n }) => document.querySelectorAll(sel).length >= n ? true : null,
            timeout,
            { sel: selector, n: count }
        )
    }

    async waitForFoundryReady() {
        await waitForCondition(
            this.page,
            () => typeof game !== "undefined" && game?.ready === true,
            this.config?.foundryReadyTimeout ?? 60000,
            1000
        )
    }

    /** Take a debug screenshot saved to test-data/screenshots/<filename>. */
    async screenshot(filename) {
        return takeScreenshot(this.page, this.config?.testDataPath, filename)
    }

    async openChat() {
        const chatSel = '[aria-label="Chat Messages"]'
        await this.page.waitForSelector(chatSel, { state: "visible" })
        await this.page.click(chatSel)
        await this._pause()
    }

    async clearChat() {
        const chatSel = '[aria-label="Chat Messages"]'
        await this.page.waitForSelector(chatSel, { state: "visible" })
        await this.page.click(chatSel)
        await this._pause()

        await this.page.waitForSelector('[aria-label="Clear Chat Log"]', { state: "visible" })
        await this.page.evaluate(() => document.querySelector('[aria-label="Clear Chat Log"]').click())
        await this._pause()

        const confirmSel = 'button[type="submit"][data-action="yes"]'
        await this.page.waitForSelector(confirmSel, { state: "visible" })
        await this.page.click(confirmSel)
        await this._pause()
    }

    async submitDialog() {
        const sel = "footer.form-footer button[type='submit']"
        await this.page.waitForSelector(sel, { state: "visible" })
        await this.page.click(sel)
        await this._pause()
    }

    async sendChatCommand(text) {
        const chatSel = '[aria-label="Chat Messages"]'
        await this.page.waitForSelector(chatSel, { state: "visible" })
        await this.page.click(chatSel)
        await this._pause()

        const editorSel = ".editor-container div[contenteditable='true']"
        await this.page.waitForSelector(editorSel, { state: "visible" })
        await this.page.click(editorSel)
        await this._pause()

        await this.page.keyboard.type(text)
        await this.page.keyboard.press("Enter")
    }

    async clickInLastChatMessage(selector) {
        await this.page.evaluate((sel) => {
            const messages = document.querySelectorAll(".chat-scroll li.chat-message")
            const last = messages[messages.length - 1]
            if (!last) throw new Error("No chat messages found")
            const btn = last.querySelector(sel)
            if (!btn) throw new Error(`clickInLastChatMessage: "${sel}" not found in last chat message`)
            btn.click()
        }, selector)
        await this._pause()
    }

    async waitForTextInLastChatMessage(text, timeout = 10000) {
        await waitForCondition(
            this.page,
            (text) => {
                const messages = document.querySelectorAll(".chat-scroll li.chat-message")
                const last = messages[messages.length - 1]
                if (!last) return null
                return Array.from(last.querySelectorAll("*")).some(e => e.textContent.trim() === text) ? true : null
            },
            timeout,
            this.pollInterval,
            text
        )
    }

    async waitForTextInLastChatMessageContaining(cardSelector, text, timeout = 10000) {
        await waitForCondition(
            this.page,
            ({ cardSel, text }) => {
                const messages = Array.from(document.querySelectorAll(".chat-scroll li.chat-message"))
                const cardMsg = messages.findLast(m => m.querySelector(".message-content " + cardSel))
                if (!cardMsg) return null
                const card = cardMsg.querySelector(".message-content " + cardSel)
                return Array.from(card.querySelectorAll("*")).some(e => e.textContent.trim() === text) ? true : null
            },
            timeout,
            this.pollInterval,
            { cardSel: cardSelector, text }
        )
    }

    async writeInLastChatMessageContaining(cardSelector, inputSelector, value) {
        await this.page.evaluate(({ cardSel, inputSel, value }) => {
            const messages = Array.from(document.querySelectorAll(".chat-scroll li.chat-message"))
            const cardMsg = messages.findLast(m => m.querySelector(".message-content " + cardSel))
            if (!cardMsg) throw new Error(`writeInLastChatMessageContaining: no message with "${cardSel}" found in chat`)
            const input = cardMsg.querySelector(".message-content " + cardSel + " " + inputSel)
            if (!input) throw new Error(`writeInLastChatMessageContaining: "${inputSel}" not found inside "${cardSel}"`)
            input.value = value
            input.dispatchEvent(new Event("change", { bubbles: true }))
        }, { cardSel: cardSelector, inputSel: inputSelector, value })
    }

    async clickInLastChatMessageContaining(cardSelector, selector) {
        await this.page.evaluate(({ cardSel, sel }) => {
            const messages = Array.from(document.querySelectorAll(".chat-scroll li.chat-message"))
            const cardMsg = messages.findLast(m => m.querySelector(".message-content " + cardSel))
            if (!cardMsg) throw new Error(`clickInLastChatMessageContaining: no message with "${cardSel}" found in chat`)
            const btn = cardMsg.querySelector(".message-content " + cardSel + " " + sel)
            if (!btn) throw new Error(`clickInLastChatMessageContaining: "${sel}" not found inside "${cardSel}"`)
            btn.click()
        }, { cardSel: cardSelector, sel: selector })
        await this._pause()
    }

    async rightClickLastChatMessage(itemText) {
        const messages = await this.page.locator(".chat-sidebar .chat-scroll li.chat-message").all()
        const last = messages[messages.length - 1]
        if (!last) throw new Error("rightClickLastChatMessage: no chat messages found")
        await last.click({ button: "right" })
        await this._pause()

        await this.page.waitForSelector("nav#context-menu", { state: "visible" })

        await this.page.evaluate((text) => {
            const items = document.querySelectorAll("nav#context-menu li.context-item")
            const item = Array.from(items).find(li => {
                const span = li.querySelector("span")
                return span && span.textContent.trim() === text
            })
            if (!item) throw new Error(`rightClickLastChatMessage: context item "${text}" not found`)
            item.click()
        }, itemText)
        await this._pause()
    }

    async rightClickLastChatMessageContaining(containerSel, itemText) {
        const locator = this.page.locator(".chat-scroll li.chat-message").filter({ has: this.page.locator(".message-content " + containerSel) }).last()
        await locator.click({ button: "right" })
        await this._pause()

        await this.page.waitForSelector("nav#context-menu", { state: "visible" })

        await this.page.evaluate((text) => {
            const items = document.querySelectorAll("nav#context-menu li.context-item")
            const item = Array.from(items).find(li => {
                const span = li.querySelector("span")
                return span && span.textContent.trim() === text
            })
            if (!item) throw new Error(`rightClickLastChatMessageContaining: context item "${text}" not found`)
            item.click()
        }, itemText)
        await this._pause()
    }

    async clickInLastChatMessageByText(text) {
        await this.page.evaluate((text) => {
            const messages = document.querySelectorAll(".chat-scroll li.chat-message")
            const last = messages[messages.length - 1]
            if (!last) throw new Error("No chat messages found")
            const el = Array.from(last.querySelectorAll("*")).find(e => e.textContent.trim() === text)
            if (!el) throw new Error(`clickInLastChatMessageByText: "${text}" not found in last chat message`)
            el.click()
        }, text)
        await this._pause()
    }

    async selectTokensByName(names) {
        const missing = await this.page.evaluate((names) => {
            const tokens = canvas.tokens.objects.children
            const missing = []
            names.forEach((name, i) => {
                const token = tokens.find(t => t.name === name)
                if (!token) { missing.push(name); return }
                token.setTarget(true, { releaseOthers: i === 0 })
            })
            return missing
        }, names)
        if (missing.length) throw new Error(`selectTokensByName: tokens not found on scene: ${missing.join(", ")}`)
    }

    async getActorFromTokenByName(name) {
        return this.page.evaluate((name) => {
            const token = canvas.tokens.objects.children.find(t => t.name === name)
            if (!token) throw new Error(`getActorFromTokenByName: token "${name}" not found on scene`)
            if (!token.actor) throw new Error(`getActorFromTokenByName: token "${name}" has no actor`)
            const actor = token.actor
            const obj = actor.toObject()
            obj.items = obj.items.map(raw => {
                const live = actor.items.get(raw._id)
                if (live?.system?.total !== undefined) raw.system = { ...raw.system, total: live.system.total }
                return raw
            })
            return { tokenUuid: token.document.uuid, ...obj }
        }, name)
    }

    // -------------------------------------------------------------------------
    // Internal
    // -------------------------------------------------------------------------

    _pause(ms = 100) {
        return new Promise(r => setTimeout(r, ms))
    }
}
