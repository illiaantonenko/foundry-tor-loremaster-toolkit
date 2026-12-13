// TOR2e Loremaster's Toolkit — entry point: API + Loremaster toolbar.
import * as L from "./lib.mjs";
import { journeyStart, journeyEnd, companyRest } from "./journey-tools.mjs";
import * as Hex from "./hexmap.mjs";
import * as Dice from "./tabledice.mjs";
import * as Tv from "./tv.mjs";
import * as Fight from "./fight.mjs";
import * as Session from "./sessionlog.mjs";
import * as PV from "./playerview.mjs";
import * as Rules from "./combat-rules.mjs";
import * as Assist from "./assistant.mjs";
import * as Fx from "./fx.mjs";
const { MOD } = L;

/** every tool once: [name, title, icon, run] — shown in the "Loremaster" scene-controls group (GM only) */
export const TOOLS = [
  ["askRoll", "Ask for a roll", "fa-solid fa-dice", () => L.requestRolls()],
  ["shadow", "Shadow test", "fa-solid fa-moon", () => L.shadowTest()],
  ["council", "Council", "fa-solid fa-comments", () => L.council()],
  ["endeavour", "Skill endeavour", "fa-solid fa-hammer", () => L.endeavour()],
  ["hoard", "Treasure hoard", "fa-solid fa-gem", () => L.hoard()],
  ["journeyStart", "Journey start", "fa-solid fa-route", () => journeyStart()],
  ["march", "Marching test", "fa-solid fa-person-hiking", () => L.marchingTest()],
  ["journeyEvent", "Journey event", "fa-solid fa-bolt", () => L.journeyEvent()],
  ["journeyEnd", "Journey end", "fa-solid fa-flag-checkered", () => journeyEnd()],
  ["rest", "Company rest (remove Fatigue)", "fa-solid fa-campground", () => companyRest()],
  ["assistant", "Combat Assistant (current turn)", "fa-solid fa-khanda", () => Assist.openAssistant()],
  ["fight", "Set up a fight", "fa-solid fa-swords", () => Fight.setupFight()],
  ["fell", "Fell abilities of the adversaries", "fa-solid fa-skull", () => Fight.openFellPanel()],
  ["stanceBoard", "Make this scene a stance board", "fa-solid fa-bullseye", () => Fight.markStanceBoard()],
  ["eye", "Eye of Mordor", "fa-solid fa-eye", () => L.eyePanel()],
  ["tableDice", "Table dice: players roll real dice (toggle)", "fa-solid fa-hand-holding", active => game.settings.set(MOD, "tableDice", !!active), { toggle: true, active: () => game.settings.get(MOD, "tableDice") }],
  ["session", "Session log: start / write the chronicle", "fa-solid fa-book-open", () => Session.sessionTool()],
  ["picture", "Show a picture to everyone (cinematic)", "fa-solid fa-panorama", () => Fx.showPicture()],
  ["atmosphere", "Atmosphere: weather, darkness, torchlight", "fa-solid fa-cloud-moon", () => Fx.atmosphere()],
  ["homeTable", "Home table: TV account with all heroes", "fa-solid fa-tv", () => Tv.homeTable()],
  ["playersView", "Players' view: show the background players see (toggle)", "fa-solid fa-eye-low-vision", active => PV.setPlayersView(!!active), { toggle: true, active: () => PV.state.on }],
  ["hexmap", "Hex map: paint regions, plan a route", "fa-solid fa-map-location-dot", () => Hex.openPainter()],
  ["hexOverlay", "Show the hex map overlay", "fa-solid fa-border-all", active => { Hex.overlayState.shown = !!active; Hex.draw(); }, { toggle: true, active: () => Hex.overlayState.shown }]
];
export const extraTools = [];   // other files push [name, title, icon, run, opts] here before the controls render

Hooks.on("getSceneControlButtons", controls => {
  if (!game.user.isGM) return;
  const tools = { pointer: { name: "pointer", order: 0, title: "Loremaster's Toolkit", icon: "fa-solid fa-hat-wizard", onChange: () => {} } };
  [...TOOLS, ...extraTools].forEach(([name, title, icon, run, opts = {}], i) => {
    tools[name] = { name, title, icon, order: i + 1, button: !opts.tool && !opts.toggle, toggle: !!opts.toggle, active: opts.toggle ? !!opts.active?.() : undefined,
      onChange: (ev, active) => { try { return run(active); } catch (e) { console.error(MOD, e); } } };
  });
  controls.loremaster = { name: "loremaster", order: 99, title: "Loremaster", icon: "fa-solid fa-hat-wizard", visible: game.user.isGM, tools, activeTool: "pointer" };
});

Hooks.once("ready", () => {
  game.socket.on(L.SOCKET, data => { if (data?.type === "result" && L.isMainGM()) L.deliverResult(data); });
  game.tor2eToolkit = { journeyStart, journeyEnd, companyRest, journeyEvent: L.journeyEvent, marchingTest: L.marchingTest, requestRolls: L.requestRolls,
    shadowTest: L.shadowTest, council: L.council, endeavour: L.endeavour, hoard: L.hoard, arrivalRolls: L.arrivalRolls, eyePanel: L.eyePanel,
    hex: Hex, dice: Dice, tv: Tv, fight: Fight, session: Session, playerView: PV, rules: Rules, assistant: Assist, fx: Fx, addShadow: L.addShadow, evaluatePhysical: L.evaluatePhysical, statOf: L.statOf, facesOf: L.facesOf, startingEye: L.startingEye, TOOLS, extraTools,
    _resolveRow: L.resolveRow, _resolveEvent: L.resolveEvent, _eyeAdd: L.eyeAdd, _autoApply: L.autoApply,
    _attacksThisRound: L.attacksThisRound, _spentThisRound: L.spentThisRound };
  Hooks.callAll(`${MOD}.ready`, game.tor2eToolkit);
  console.log(`${MOD} | ready`);
});
