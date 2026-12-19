import { HeadlessFoundry } from "./framework.mjs"

// Child process behind HeadlessFoundry#openAsUser. Runs one logged-in client and executes helper calls for the parent.

let fw

// Browsers only log these. Players trigger some in normal use, e.g. when a system browses files they may not see.
process.on("unhandledRejection", error => console.error(error))

const revive = arg => arg?.__fn ? (0, eval)(`(${arg.__fn})`) : arg

process.on("message", async ({ id, method, args }) => {
    try {
        let result
        if (method === "start") await (fw = new HeadlessFoundry(args[0])).start()
        else result = await fw[method](...args.map(revive))
        process.send({ id, result })
    } catch (error) {
        process.send({ id, error: { message: error.message, stack: error.stack } })
    }
})

process.on("disconnect", () => process.exit())
