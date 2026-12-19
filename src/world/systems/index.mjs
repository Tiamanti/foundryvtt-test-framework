import * as impmal from "./impmal.mjs"
import * as wfrp4e from "./wfrp4e.mjs"

/**
 * Game systems the world builder can fill a world for. Each module exports:
 *   createActor(definition, data)       create an actor from a helper's definition, merged with `data`
 *   initialiseModules(fw, moduleIds)    import the content of premium modules
 * plus the definition helpers used in test configs. Helpers run outside Foundry and must return plain data.
 */
export const SYSTEMS = { impmal, wfrp4e }
