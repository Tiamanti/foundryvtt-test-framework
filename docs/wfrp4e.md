# Warhammer Fantasy Roleplay 4e

Helpers for describing a `wfrp4e` world. See the [README](../README.md) for the rest of the world definition.

```js
import { defineWorld } from "foundryvtt-test-framework/world"
import { character, npc, fromCompendium } from "foundryvtt-test-framework/wfrp4e"

export default defineWorld(import.meta.url, {
    foundry: "14.371",
    world: "my-test-world",
    system: "wfrp4e@10.2.1",
    modules: [
        "warhammer-lib@3.5.2",
        "wfrp4e-core@8.0.2",
        { id: "my-module", path: "../..", build: "npm run release" },
    ],
    users: ["Player"],
    settings: { "wfrp4e.useGroupAdvantage": true },
    actors: [
        character("Hero", { owner: "Player", characteristics: { ws: 40 }, skills: { Perception: 45 }, items: ["Hand Weapon"] }),
        npc("Bandit", { move: 3 }),
        fromCompendium("Boss", "wfrp4e-core.actors", { source: "Goblin" }),
    ],
})
```

`warhammer-lib` is always required. Skills and items come from compendiums, so `wfrp4e-core` is needed as well. It is a premium module: the licence's account must own it.

## Actors

| Helper | Creates |
|--------|---------|
| `character(name, options)` | A player character with every basic skill |
| `npc(name, options)` | An NPC with every basic skill |
| `fromCompendium(name, pack, options)` | A copy of a compendium actor. `source` is its name there, if different. The options below are applied on top. |

| Option | Description |
|--------|-------------|
| `characteristics` | `ws`, `bs`, `s`, `t`, `i`, `ag`, `dex`, `int`, `wp`, `fel`. Default 20. |
| `skills` | Final values by name, e.g. `{ "Melee (Basic)": 45 }`. At least the value of the characteristic. Missing skills are added. |
| `items` | Names of trappings, talents, spells and so on, from any installed compendium |
| `move` | Movement. Default 4. |
| `fortune` | Fortune points |
| `owner` | A user from `users`. Their first actor becomes their character. |

## Good to know

- Weapons and armour are not equipped. Set `system.equipped.value` in the test if you need that.
- Some items ask a question when they are added to an actor. If building the world times out, the error shows the open window.
- The system only passes changes of `wfrp4e.groupAdvantageValues` on to combatants once that setting has been saved. Set it once before testing group advantage.

## Examples

- [wfrp4e-pursuits](https://github.com/Tiamanti/wfrp4e-pursuits): chat cards, opposed tests, several players, headless and browser mode
