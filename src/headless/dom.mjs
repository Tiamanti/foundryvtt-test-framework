import { JSDOM, VirtualConsole } from "jsdom"

// Node's own implementations that must survive: Foundry works with them, and Node internals need them.
const KEEP_NODE = new Set([
    "globalThis", "global", "window", "self", "process", "Buffer", "console", "performance", "crypto",
    "setTimeout", "clearTimeout", "setInterval", "clearInterval", "queueMicrotask", "structuredClone",
    "fetch", "Headers", "Request", "Response", "URL", "URLSearchParams", "TextEncoder", "TextDecoder",
    "WebAssembly", "btoa", "atob",
])

/** Names every JavaScript realm defines. Mixing two realms' Array or Promise breaks instanceof checks. */
const ECMASCRIPT = /^(Object|Array|Function|String|Number|Boolean|Symbol|Map|Set|WeakMap|WeakSet|WeakRef|Promise|Proxy|Reflect|JSON|Math|Date|RegExp|\w*Error|\w+Array|ArrayBuffer|SharedArrayBuffer|DataView|BigInt|Intl|Atomics|Iterator|FinalizationRegistry|NaN|Infinity|undefined|eval|parseInt|parseFloat|isNaN|isFinite|encodeURI|encodeURIComponent|decodeURI|decodeURIComponent|escape|unescape)$/

const define = (name, value) => Object.defineProperty(globalThis, name, { value, writable: true, configurable: true })
const noop = () => {}

/**
 * Turn Node's global scope into a simulated browser window, so that `window === globalThis`
 * and Foundry's client, the system, modules and the tests all share one scope.
 *
 * @param {string} html
 * @param {string} url
 * @param {(error: Error) => void} onError - receives errors thrown by DOM event listeners
 * @returns {Promise<JSDOM>}
 */
export async function installDom(html, url, onError) {
    const virtualConsole = new VirtualConsole()
    virtualConsole.on("jsdomError", error => {
        if (!/not.implemented/i.test(`${error.type} ${error.message}`)) onError(error.cause ?? error)
    })
    const dom = new JSDOM(html, { url, pretendToBeVisual: true, virtualConsole })
    const { window } = dom

    // Let jsdom fire its own DOMContentLoaded first: Foundry must only react to the one we dispatch.
    if (window.document.readyState !== "complete") {
        await new Promise(resolve => window.addEventListener("load", resolve, { once: true }))
    }

    for (const name of Object.getOwnPropertyNames(window)) {
        if (KEEP_NODE.has(name) || ECMASCRIPT.test(name)) continue
        Object.defineProperty(globalThis, name, {
            configurable: true,
            enumerable: Object.getOwnPropertyDescriptor(window, name).enumerable,
            get: () => window[name],
            set: value => define(name, value),
        })
    }
    for (const name of [
        "addEventListener", "removeEventListener", "dispatchEvent", "getComputedStyle",
        "requestAnimationFrame", "cancelAnimationFrame", "getSelection",
    ]) define(name, window[name].bind(window))
    for (const name of ["window", "self", "top", "parent"]) define(name, globalThis)

    polyfill(window)
    return dom
}

/** Browser features Foundry touches that jsdom does not provide. None of them do real work. */
function polyfill(window) {
    class Observer {
        observe() {}
        unobserve() {}
        disconnect() {}
        takeRecords() { return [] }
    }
    define("ResizeObserver", Observer)
    define("IntersectionObserver", Observer)

    class AudioNode {
        connect(target) { return target }
        disconnect() {}
    }
    for (const name of [
        "AudioNode", "BiquadFilterNode", "ConvolverNode", "GainNode", "AudioBufferSourceNode",
        "AnalyserNode", "MediaElementAudioSourceNode", "AudioBuffer", "MediaStream",
    ]) define(name, class extends AudioNode {})
    define("AudioContext", class {
        state = "suspended"
        destination = {}
        createGain() { return Object.assign(new AudioNode(), { gain: { value: 1, setValueAtTime: noop } }) }
        createAnalyser() { return new AudioNode() }
        async resume() {}
        async close() {}
        addEventListener() {}
    })

    define("Worker", class {
        postMessage() {}
        terminate() {}
        addEventListener() {}
    })
    define("WebGLRenderingContext", class {})
    define("WebGL2RenderingContext", class {})
    define("OffscreenCanvas", class {})
    define("FontFace", class {
        constructor(family) { this.family = family }
        async load() { return this }
    })
    define("FormDataEvent", class extends window.Event {
        constructor(type, options = {}) {
            super(type, options)
            this.formData = options.formData
        }
    })
    define("CSS", {
        escape: s => String(s).replace(/([^\w-])/g, "\\$1"),
        supports: () => true,
        px: v => `${v}px`,
    })
    define("matchMedia", media => ({
        media, matches: /dark/.test(media), addEventListener: noop, removeEventListener: noop,
    }))
    define("scrollTo", noop)
    define("open", () => null)

    const { document } = window
    document.fonts ??= {
        add: noop, check: () => true, forEach: noop, load: async () => [], ready: Promise.resolve(),
        [Symbol.iterator]: function* () {},
    }
    document.elementFromPoint ??= () => null
    document.elementsFromPoint ??= () => []

    const element = window.Element.prototype
    element.animate ??= () => ({
        finished: Promise.resolve(), cancel: noop, play: noop, pause: noop, finish: noop,
        addEventListener: (type, fn) => { if (type === "finish") queueMicrotask(fn) },
    })
    element.getAnimations ??= () => []
    element.scrollIntoView ??= noop
    element.scrollTo ??= noop
    element.setPointerCapture ??= noop
    element.releasePointerCapture ??= noop
    element.checkVisibility ??= () => true

    const htmlElement = window.HTMLElement.prototype
    htmlElement.showPopover ??= noop
    htmlElement.hidePopover ??= noop
    htmlElement.togglePopover ??= noop
    const dialog = window.HTMLDialogElement.prototype
    dialog.show ??= function () { this.open = true }
    dialog.showModal ??= dialog.show
    dialog.close ??= function (returnValue) {
        if (!this.open) return
        this.open = false
        if (returnValue !== undefined) this.returnValue = returnValue
        this.dispatchEvent(new window.Event("close"))
    }

    if (!("innerText" in htmlElement)) {
        Object.defineProperty(htmlElement, "innerText", {
            configurable: true,
            get() { return this.textContent },
            set(value) { this.textContent = value },
        })
    }

    window.HTMLCanvasElement.prototype.getContext = () => null
    Object.assign(window.HTMLMediaElement.prototype, { load: noop, pause: noop, play: async () => {} })
}
