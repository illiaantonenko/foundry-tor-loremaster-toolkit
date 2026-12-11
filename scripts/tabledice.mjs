// Table dice: players roll real dice and the values are typed into Foundry, so the system still does everything
// (TN, icons, Piercing Blows, damage, Shadow…). Uses Foundry's dice fulfilment ("manual" method) for the TOR dice.
// The tor2e dice roll themselves synchronously, so their roll() is routed through Foundry's fulfilment when manual.
import { MOD } from "./lib.mjs";

const HERO = ["f", "s", "w"];        // tor2e term commands: Feat, Success, Weary Success (heroes)
const FOE = ["e", "t", "x"];         // the same rolled for adversaries (Eye = success)
const PLAIN = ["d6", "d12"];         // what Foundry's dice configuration sees for all of them

Hooks.once("init", () => {
  game.settings.register(MOD, "tableDice", { scope: "world", config: true, type: Boolean, default: false,
    name: "Table dice (physical dice for heroes)", onChange: () => applyTableDice(),
    hint: "Every hero roll (sheet, attack, Protection, Shadow, our cards' 🎲) asks for the values of real dice instead of rolling. Users need the 'Manual rolls' permission (Trusted Player by default)." });
  game.settings.register(MOD, "tableDiceGM", { scope: "world", config: true, type: Boolean, default: false,
    name: "Table dice: the Loremaster's dice too", onChange: () => applyTableDice(),
    hint: "Adversary rolls and plain dice (journey events, hoards) also ask for real dice on the GM's screen." });
  game.settings.register(MOD, "diceConfigBackup", { scope: "client", config: false, type: Object, default: null });
});

// tor2e dice report "d12"/"d6" as their denomination, so Foundry cannot tell a Feat die from a plain d12:
// while Table dice is on, d12/d6 are set to "manual" and the dice that should stay digital are filtered out here.
const heroDie = t => ["TORFeatBaseDie", "TORSuccessDie", "TORWearySuccessDie"].includes(t.constructor?.name);
const foeDie = t => /^TORSauronic/.test(t.constructor?.name ?? "");
export function wantsTableDice(term) {
  if (!game.settings.get(MOD, "tableDice")) return true;   // off: Foundry's normal behaviour
  if (heroDie(term)) return true;
  return game.user.isGM ? game.settings.get(MOD, "tableDiceGM") : !foeDie(term);
}
Hooks.once("ready", () => {
  const R = foundry.dice.Roll, orig = R.identifyFulfillableTerms;
  if (!R._tkFiltered) {
    R.identifyFulfillableTerms = function (terms) { return orig.call(this, terms).filter(t => wantsTableDice(t)); };
    R._tkFiltered = true;
  }
  for (const d of [...HERO, ...FOE]) {
    const cls = CONFIG.Dice.terms[d];
    if (!cls || !Object.prototype.hasOwnProperty.call(cls.prototype, "roll") || cls.prototype._tkManual) continue;
    const own = cls.prototype.roll;
    // registered by the resolver for manual entry → Foundry's fulfilment; otherwise the system's own random roll
    cls.prototype.roll = function (options = {}) {
      if (!options.minimize && !options.maximize && this.method === "manual" && this._id)
        return foundry.dice.terms.DiceTerm.prototype.roll.call(this, options);
      return own.call(this, options);
    };
    cls.prototype._tkManual = true;
  }
  // tor2e results carry sortResult/customResult (Eye/Gandalf = 0, Weary 1–3 = 0); typed results get them before keep/drop
  const norm = {
    TORFeatBaseDie: r => r !== 11 ? r : 0, TORSauronicFeatBaseDie: r => r !== 12 ? r : 0,
    TORWearySuccessDie: r => r >= 4 ? r : 0, TORSauronicWearySuccessDie: r => r >= 4 ? r : 0
  };
  const Base = Object.getPrototypeOf(CONFIG.Dice.terms.s?.prototype ?? {})?.constructor;   // TORBaseDie
  if (Base?.prototype && !Base.prototype._tkNorm) {
    const orig = Base.prototype._evaluateModifiers;
    Base.prototype._evaluateModifiers = async function (...args) {
      const f = norm[this.constructor.name] ?? (r => r);
      for (const res of this.results) if (res.customResult === undefined) { res.customResult = f(res.result); res.sortResult = f(res.result); }
      return orig.apply(this, args);
    };
    Base.prototype._tkNorm = true;
  }
  applyTableDice();
});

/** this browser's dice configuration follows the world switches; the user's own choices are restored when it is off */
export async function applyTableDice() {
  const on = game.settings.get(MOD, "tableDice");
  const key = Roll.DICE_CONFIGURATION_SETTING;
  const cur = foundry.utils.deepClone(game.settings.get("core", key) ?? {});
  const want = on ? PLAIN : [];
  const managed = PLAIN;
  let backup = game.settings.get(MOD, "diceConfigBackup");
  if (on && !backup) { backup = Object.fromEntries(managed.map(d => [d, cur[d] ?? ""])); await game.settings.set(MOD, "diceConfigBackup", backup); }
  const next = { ...cur };
  for (const d of managed) next[d] = want.includes(d) ? "manual" : (backup?.[d] ?? "");
  if (!on && backup) await game.settings.set(MOD, "diceConfigBackup", null);
  if (JSON.stringify(next) !== JSON.stringify(cur)) await game.settings.set("core", key, next);
  if (on && !game.user.hasPermission("MANUAL_ROLLS") && !game.user.isGM)
    ui.notifications.warn("Table dice is on, but this user may not enter dice: make the user a Trusted Player (or grant 'Manual rolls').");
}
export const tableDiceOn = () => game.settings.get(MOD, "tableDice");

/* friendlier entry form: Feat dice as a list with Eye / Gandalf, a short legend */
Hooks.on("renderRollResolver", (app, html) => {
  const el = html instanceof HTMLElement ? html : html[0];
  if (!el || el.querySelector(".tk-dice-hint")) return;
  let feat = false;
  for (const label of el.querySelectorAll("label.die-input[data-denomination]")) {
    const d = label.dataset.denomination, input = label.querySelector("input");
    if (!input) continue;
    if (["f", "e", "d12"].includes(d)) {
      feat = true;
      // Foundry reads the number input on submit, so it stays (hidden) and the list writes into it
      const sel = document.createElement("select");
      sel.innerHTML = `<option value="">Feat…</option>` + Array.from({ length: 10 }, (_, i) => `<option value="${i + 1}">${i + 1}</option>`).join("")
        + `<option value="11">👁 Eye</option><option value="12">ᚱ Gandalf</option>`;
      sel.value = input.value || "";
      sel.addEventListener("change", () => { input.value = sel.value; input.dispatchEvent(new Event("change", { bubbles: true })); });
      input.style.display = "none";
      input.before(sel);
    } else if (["s", "w", "t", "x", "d6"].includes(d)) input.placeholder = "1–6";
  }
  const p = document.createElement("p");
  p.className = "tk-dice-hint"; p.style.cssText = "font-size:.9em;opacity:.8;margin:0 0 6px";
  p.textContent = feat ? "Type the dice rolled on the table. Feat die: pick the face — 👁 Eye of Sauron or ᚱ Gandalf rune. Success dice: 1–6 (6 = icon)." : "Type the dice rolled on the table.";
  el.querySelector(".formula")?.after(p);
});
