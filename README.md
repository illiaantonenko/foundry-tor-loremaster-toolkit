# TOR2e Loremaster's Toolkit

Loremaster automation for **The One Ring, 2nd edition** on Foundry VTT (system `tor2e`). Everything is in one
**Loremaster** toolbar group (GM only); hotbar macros are optional.

> Unofficial fan work. It contains **no text, maps or art** from Free League's books: rules are referenced by
> page number of the Core Rules. You need the tor2e system and your own copy of the rules.

## Features

| Tool | What it does |
|---|---|
| **Ask for a roll** | One card for one, several or all heroes: roll in Foundry, send the request to the player, type physical dice, or decide. Results (with dice faces) arrive together; optional public summary. |
| **Shadow test** | Dread (Valour) / Greed and Sorcery (Wisdom) / Misdeed (no roll). Cause list with the usual points, success removes 1 + icons, Miserable and Shadow Scars handled. |
| **Council** | Resistance 3/6/9, introduction sets the time limit, audience attitude ±1d on every roll, successes + icons, Success / at a price / Disaster. |
| **Skill endeavour** | Resistance, time limit (or none), any skills, "End here". |
| **Journeys** | Journey start (from a planned route or typed), marching test (TRAVEL), journey events by region and terrain with Fatigue and consequences, Journey end with arrival TRAVEL rolls, company rest. Everything is logged in the system's Journey Log. |
| **Hex map** | Paint Border/Wild/Dark regions and road/hard/impassable terrain over your journey map (or detect regions from the map's colours), plan a route from the Company token — hexes and hard terrain are counted, marching tests move the token, journey events read the hex, the Journey Log gets a picture of the route. |
| **Treasure hoard** | Lesser/greater/marvellous: value × heroes, Feat dice for magical finds and their nature, Greed test on tainted finds, share-out written to the sheets. |
| **Combat Assistant** | One window per hero on their turn: stance effects and advice, Rearward legality, which attacks are allowed now (and why not), the stance's combat task with its effect, battle roll, escape, helm off, Weary/Wounded/Hope reminders. A foe view for the Loremaster. Special damage options follow the book, and attack cards show the Piercing Blow sum. |
| **Table effects** | Cinematic pictures, boss reveals, Eye of Sauron and Gandalf-rune moments, Piercing Blow and Wounded banners, Shadow vignettes, a dark aura for Miserable heroes, hit shakes, torchlight and weather — each can be switched off. |
| **Fights** | Set up an encounter in one dialog (tokens placed, Att./Def.), a **stance board** (drag a hero into a ring to set its stance in close combat), Fell abilities panel (cost paid, simple effects applied), and combat helpers in the roll dialog: shield doubling in the Opening Volley, no ranged attacks in close combat unless Rearward, second-attack warning, spend Hate/Resolve for +1d, automatic damage. |
| **Table dice** | Players roll real dice and type them in: every hero roll asks for the dice (Feat die as a list with 👁 Eye and ᚱ Gandalf), the system does the rest. Optional for the Loremaster's dice. |
| **Home table** | A shared player account for a TV: owns all heroes, clean layout with a big chat, follows the Loremaster's view. |
| **Eye of Mordor** | Optional Eye Awareness tracking with the Hunt threshold. |
| **Session log** | Mark the start of a session; at the end the chat becomes a readable chronicle in a Journal entry. |

## Install

Foundry → Add-on Modules → Install Module → paste the manifest URL
`https://raw.githubusercontent.com/illiaantonenko/foundry-tor-loremaster-toolkit/main/module.json`
and enable the module in your world.
Requires Foundry 14 and tor2e ≥ 6.3. Optional: Dice So Nice, TOR2E Game Control.

## Setting up the hex map

1. Open your journey map scene, then **Loremaster → Hex map**.
2. Enter the hex grid (hex width, row step and offset in scene pixels; pointy-top hexes, odd rows shifted right) and **Save grid** — the outline should sit on the printed hexes.
3. **Detect regions from map colours** (if your map colours its lands) and paint the rest: roads, hard terrain, impassable hexes, place names.
4. Put the Company's token on the map. In **Route** mode click the destination to start a journey.

## Licence

MIT — see LICENSE. The One Ring is © Free League Publishing; this module is not affiliated with or endorsed by them.
