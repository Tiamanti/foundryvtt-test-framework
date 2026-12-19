import { existsSync, readFileSync, statSync } from "node:fs"
import { createRequire } from "node:module"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import vm from "node:vm"
import { JSDOM } from "jsdom"
import { installDom } from "./dom.mjs"

const DICE_OVERRIDE = fileURLToPath(new URL("../../dice-override/content.js", import.meta.url))

// Express serves these node_modules folders under /scripts.
const SCRIPT_PACKAGES = [
    "handlebars/dist", "handlebars-intl/dist", "jquery/dist", "pixi.js/dist", "@pixi/particle-emitter/dist",
    "@pixi/graphics-smooth/dist", "@pixi/basis/dist", "simple-peer", "showdown/dist", "spark-md5",
]

// Texture decoding needs WebGL; the socket is replaced with a Node one that can carry the session cookie.
const SKIPPED_SCRIPTS = /^scripts\/(ktx2\/|socket\.io)/

/**
 * Log in to a running Foundry server and boot its real client inside this process.
 * Resolves once `game.ready` is true.
 *
 * @param {object} options
 * @param {string} options.baseUrl
 * @param {string} options.userName
 * @param {string} options.foundryNodePath
 * @param {string} options.testDataPath
 * @param {number} options.readyTimeout
 * @param {(error: Error) => void} options.onError
 * @returns {Promise<{ pending: () => number, disconnect: () => void }>}
 */
export async function bootClient({ baseUrl, userName, foundryNodePath, testDataPath, readyTimeout, onError }) {
    if (globalThis.game) throw new Error("Only one Foundry client can run per process")

    const { io } = createRequire(join(foundryNodePath, "package.json"))("socket.io-client")
    const cookie = await login(io, baseUrl, userName)
    const page = await fetch(`${baseUrl}/game`, { headers: { Cookie: cookie } })
    if (!page.ok) throw new Error(`Foundry refused the game page for "${userName}": HTTP ${page.status}`)
    const { html, scripts, inlineScripts } = splitPage(await page.text())

    const NativeAbortController = AbortController
    const dom = await installDom(html, `${baseUrl}/game`, onError)
    dom.cookieJar.setCookieSync(cookie, baseUrl)
    installFetch(baseUrl, cookie, NativeAbortController)

    const resolveFile = src => {
        const path = decodeURIComponent(src.split("?")[0]).replace(/^\//, "")
        const name = path.replace(/^scripts\//, "")
        const candidates = [
            join(testDataPath, "Data", path),
            join(foundryNodePath, "public", path),
            ...SCRIPT_PACKAGES.map(dir => join(foundryNodePath, "node_modules", dir, name)),
        ]
        const file = candidates.find(f => existsSync(f) && statSync(f).isFile())
        if (!file) throw new Error(`Script "${src}" requested by the game page was not found on disk`)
        return file
    }

    for (const code of inlineScripts) vm.runInThisContext(code)
    for (const { src, isModule } of scripts) {
        if (SKIPPED_SCRIPTS.test(src)) continue
        const file = resolveFile(src)
        if (isModule) await import(pathToFileURL(file).href)
        else runScript(file)
        if (src.includes("pixi.min.js")) {
            PIXI.Assets.init = async () => {}
            PIXI.Assets.load = async () => null
        }
    }
    runScript(DICE_OVERRIDE)

    let socket
    let pending = 0
    globalThis.io = {
        connect: options => {
            socket = io(baseUrl, { ...options, extraHeaders: { Cookie: cookie, Origin: baseUrl } })
            const emit = socket.emit
            const deadline = Date.now() + readyTimeout
            socket.emit = function (event, ...args) {
                const ack = args.at(-1)
                if (event === "world") {
                    // Right after startup the server is still looking up its public address, and until
                    // then it answers with an empty world. Foundry would crash on that, so ask again.
                    const request = () => emit.call(this, "world", data => {
                        if (data.userId || Date.now() > deadline) ack(data)
                        else setTimeout(request, 100)
                    })
                    return request()
                }
                if (typeof ack === "function") {
                    pending++
                    args[args.length - 1] = (...response) => { pending--; return ack(...response) }
                }
                return emit.call(this, event, ...args)
            }
            return socket
        },
    }

    disableCanvas()
    // Dialogs wait for CSS transitions before closing, and jsdom never runs any.
    foundry.applications.api.ApplicationV2.prototype._awaitTransition = async () => {}

    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => finish(new Error(`game.ready not reached within ${readyTimeout}ms`)), readyTimeout)
        const finish = error => {
            clearTimeout(timer)
            error ? reject(error) : resolve()
        }
        Hooks.once("ready", () => finish())
        window.dispatchEvent(new Event("DOMContentLoaded"))
    })
    installTokenStandIns()

    return { pending: () => pending, disconnect: () => socket.disconnect() }
}

/**
 * Turn on modules of a running world. Done without booting the client, because a system
 * may not even load while a module it depends on is off.
 */
export async function enableModules({ baseUrl, loginUser, foundryNodePath }, moduleIds) {
    const { io } = createRequire(join(foundryNodePath, "package.json"))("socket.io-client")
    const cookie = await login(io, baseUrl, loginUser)
    const socket = io(baseUrl, { transports: ["websocket"], extraHeaders: { Cookie: cookie, Origin: baseUrl } })
    try {
        await new Promise((resolve, reject) => {
            socket.once("connect_error", reject)
            socket.once("session", resolve)
        })
        const request = (event, ...args) => new Promise(resolve => socket.emit(event, ...args, resolve))
        const { settings } = await request("world")
        const key = "core.moduleConfiguration"
        const value = JSON.stringify(Object.fromEntries(moduleIds.map(id => [id, true])))
        const existing = settings.find(s => s.key === key)
        const { error } = await request("modifyDocument", existing
            ? { type: "Setting", action: "update", operation: { updates: [{ _id: existing._id, value }] } }
            : { type: "Setting", action: "create", operation: { data: [{ key, value }] } })
        if (error) throw new Error(`Could not enable modules: ${error.message}`)
    } finally {
        socket.disconnect()
    }
}

async function login(io, baseUrl, userName) {
    const joinPage = await fetch(`${baseUrl}/join`)
    let cookie = sessionCookie(joinPage)
    const socket = io(baseUrl, {
        transports: ["websocket"], extraHeaders: { Cookie: cookie, Origin: baseUrl }, reconnection: false,
    })
    const { users } = await new Promise((resolve, reject) => {
        socket.once("connect_error", reject)
        socket.once("session", () => socket.emit("getJoinData", resolve))
    }).finally(() => socket.disconnect())

    const user = users?.find(u => u.name === userName)
    if (!user) throw new Error(`User "${userName}" not found. Available: ${users?.map(u => u.name).join(", ")}`)

    const response = await fetch(`${baseUrl}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie, Origin: baseUrl },
        // Foundry renamed "userid" to "userId" between 14.363 and 14.371.
        body: JSON.stringify({ action: "join", userid: user._id, userId: user._id, password: "" }),
    })
    if (!response.ok) throw new Error(`Could not log in as "${userName}": ${await response.text()}`)
    return sessionCookie(response) ?? cookie
}

function sessionCookie(response) {
    return response.headers.getSetCookie().map(c => c.split(";")[0]).find(c => c.startsWith("session="))
}

/** Separate the scripts, which we run ourselves, from the markup. Styles are dropped: nothing is laid out. */
function splitPage(text) {
    const page = new JSDOM(text)
    const { document } = page.window
    const scripts = []
    const inlineScripts = []
    for (const script of document.querySelectorAll("script")) {
        const src = script.getAttribute("src")
        if (src) scripts.push({ src: src.replace(/^\//, ""), isModule: script.type === "module" })
        else inlineScripts.push(script.textContent)
    }
    document.querySelectorAll("script, style, link").forEach(el => el.remove())
    const html = page.serialize()
    page.window.close()
    return { html, scripts, inlineScripts }
}

function runScript(file) {
    vm.runInThisContext(readFileSync(file, "utf8"), { filename: file })
}

/** Resolve relative URLs against the server, and send the session cookie and origin as a browser would. */
function installFetch(baseUrl, cookie, NativeAbortController) {
    const nativeFetch = globalThis.fetch
    globalThis.fetch = (input, { signal, ...init } = {}) => {
        const url = new URL(input?.url ?? input, `${baseUrl}/`)
        const headers = new Headers(init.headers)
        if (url.origin === new URL(baseUrl).origin) {
            headers.set("Cookie", cookie)
            // The server rejects posts from other origins, and Node does not say where a request comes from.
            headers.set("Origin", url.origin)
        }
        if (signal) {
            // Foundry passes jsdom's AbortSignal, which Node's fetch rejects.
            const controller = new NativeAbortController()
            if (signal.aborted) controller.abort()
            else signal.addEventListener("abort", () => controller.abort(), { once: true })
            init.signal = controller.signal
        }
        return nativeFetch(url, { ...init, headers })
    }
}

function disableCanvas() {
    localStorage.setItem("core.noCanvas", "true")
    // Any step but "not started" keeps the tour of an empty world, which needs a canvas, from opening.
    localStorage.setItem("core.tourProgress", JSON.stringify({ core: { welcome: 0 } }))
    foundry.Game.prototype.initializeCanvas = async function () {
        this.canvas.initialize()
        // Drawing the canvas normally outlasts rendering the UI, so "ready" hooks may rely on the UI existing.
        const deadline = Date.now() + 5000
        while (!document.querySelector("#chat-notifications") && Date.now() < deadline) {
            await new Promise(r => setTimeout(r, 2))
        }
    }
}

/** The parts of a canvas Token that make sense without a canvas: identity, control and targeting. */
class TokenStandIn {
    constructor(document) {
        this.document = document
    }

    get id() { return this.document.id }
    get name() { return this.document.name }
    get actor() { return this.document.actor }
    get scene() { return this.document.parent }
    get isOwner() { return this.document.isOwner }
    get controlled() { return controlled.has(this) }
    get isTargeted() { return game.user.targets.has(this) }

    control({ releaseOthers = true } = {}) {
        if (releaseOthers) controlled.clear()
        controlled.add(this)
        return true
    }

    release() {
        controlled.delete(this)
        return true
    }

    setTarget(targeted = true, { releaseOthers = true } = {}) {
        if (releaseOthers) game.user.targets.clear()
        game.user.targets[targeted ? "add" : "delete"](this)
    }
}

const controlled = new Set()
const standIns = new WeakMap()

function installTokenStandIns() {
    const placeables = () => (game.scenes.active?.tokens.contents ?? []).map(document => {
        if (!standIns.has(document)) standIns.set(document, new TokenStandIn(document))
        return standIns.get(document)
    })
    Object.defineProperty(canvas, "tokens", {
        configurable: true,
        value: {
            get placeables() { return placeables() },
            get controlled() { return [...controlled] },
            get: id => placeables().find(t => t.id === id),
            objects: { get children() { return placeables() } },
        },
    })
    Actor.implementation.prototype.getActiveTokens = function (linked = false, document = false) {
        return placeables()
            .filter(t => t.document.actorLink ? t.document.actorId === this.id : !linked && t.actor === this)
            .map(t => document ? t.document : t)
    }
}
