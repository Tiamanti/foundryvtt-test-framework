# Imperium Maledictum

Helpers for describing an `impmal` world. See the [README](../README.md) for the rest of the world definition.

```js
import { defineWorld } from "foundryvtt-test-framework/world"
import { character, npc, familiar, fromCompendium } from "foundryvtt-test-framework/impmal"

export default defineWorld(import.meta.url, {
    foundry: "14.371",
    world: "my-test-world",
    system: "impmal@4.1.0",
    modules: [
        "warhammer-lib@3.5.2",
        "impmal-core@3.3.1",
        { id: "my-module", path: "../..", build: "npm run release" },
    ],
    users: ["Player"],
    actors: [
        character("Acolyte", {
            owner: "Player",
            characteristics: { ws: 40, per: 35 },
            skills: { Awareness: 45, "Melee (One-handed)": 50 },
            items: ["Lasgun", "Psyker", "Sear"],
        }),
        npc("Heretic", { items: ["Autopistol"] }),
        familiar("Servo-skull", { characteristics: { per: 40 } }),
        fromCompendium("Truck", "impmal-core.actors", { source: "Cargo Hauler" }),
    ],
})
```

`warhammer-lib` is always required. Items come from compendiums, so most worlds need `impmal-core` as well. It is a premium module: the licence's account must own it.

## Actors

| Helper | Creates |
|--------|---------|
| `character(name, options)` | A player character |
| `npc(name, options)` | An NPC |
| `familiar(name, options)` | A familiar. Needs impmal 4.1.0 or newer. |
| `fromCompendium(name, pack, options)` | A copy of a compendium actor, e.g. a vehicle. `source` is its name there, if different. The options below are applied on top, except to vehicles, which have no characteristics or skills. |

| Option | Description |
|--------|-------------|
| `characteristics` | `ws`, `bs`, `str`, `tgh`, `ag`, `int`, `per`, `wil`, `fel`. Default 20. |
| `skills` | Final values of skills and specialisations, e.g. `{ Melee: 45, "Melee (One-handed)": 50 }` |
| `items` | Names of weapons, talents, powers and so on, from any installed compendium |
| `owner` | A user from `users`. Their first actor becomes their character. |

An advance adds 5. A skill must therefore be its characteristic plus a multiple of 5, and a specialisation its skill plus a multiple of 5.

## Good to know

- **Items are added as they are.** What normally happens when a character gains one is skipped: a psyker does not choose a first power, and origins, factions and roles grant nothing. List everything the actor should have.
- **Some items still ask a question**, such as duties, or critical wounds and augmetics that need a side. They cannot be used in `items`. If building the world times out, the error shows the open window.
- Weapons are not held. Use `item.system.equip("right")` in the test if you need that.
