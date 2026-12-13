// Special damage by the book (Core p.99, p.142-143), enforced in the system's own choice dialog:
//  · heroes: Pierce only with swords, bows, spears — and daggers ("as if it was a sword"); not with axes, cudgels, fists
//  · adversaries: Heavy Blow always; other options only if the weapon's statblock lists them (weapon "notes": Pierce, Seize, Break Shield)
// and every attack card states the Piercing Blow arithmetic, so a missing Protection roll is never a mystery.
import { MOD } from "./lib.mjs";

const SYS = "/systems/tor2e/modules";
const OPT = { "piercing-blow": /pierce/i, seize: /seize/i, "break-shield": /break\s*shield|shield/i };

Hooks.once("init", () => {
  game.settings.register(MOD, "strictSpecialDamage", { scope: "world", config: true, type: Boolean, default: true,
    name: "Special damage by the book", hint: "Heroes: Pierce only with swords, bows, spears and daggers. Adversaries: Heavy Blow plus only the options listed for the weapon used. Attack cards show the Piercing Blow sum." });
});

/** pure: which adversary options a weapon allows (Heavy Blow always) */
export function adversaryAllows(weapon) {
  const notes = `${weapon?.system?.notes?.value ?? ""} ${weapon?.system?.description?.value ?? ""}`;
  const ok = new Set(["heavy-blow"]);
  for (const [id, re] of Object.entries(OPT)) if (re.test(notes)) ok.add(id);
  return ok;
}
/** pure: may a hero Pierce with this weapon? */
export function heroMayPierce(weapon) {
  const g = weapon?.system?.group?.value;
  if (["swords", "bows", "spears"].includes(g)) return true;
  if (g === "brawling") return /dagger|knife/i.test(weapon?.name ?? "") || /pierce/i.test(weapon?.system?.notes?.value ?? "");
  return false;
}

Hooks.once("ready", async () => {
  try {
    const Adv = (await import(`${SYS}/roll/Tor2eAdversarySpecialSuccess.js`)).default;
    const Hero = (await import(`${SYS}/roll/Tor2eCharacterSpecialSuccess.js`)).default;
    if (!Adv._tkStrict) {
      const orig = Adv.from;
      Adv.from = function (weapon, ...rest) {
        const opts = orig.call(this, weapon, ...rest);
        if (!game.settings.get(MOD, "strictSpecialDamage")) return opts;
        const ok = adversaryAllows(weapon);
        for (const [id, o] of Object.entries(opts)) if (!ok.has(id)) o.available = false;
        return opts;
      };
      Adv._tkStrict = true;
    }
    if (!Hero._tkStrict) {
      const orig = Hero.from;
      Hero.from = function (weapon, ...rest) {
        const opts = orig.call(this, weapon, ...rest);
        if (game.settings.get(MOD, "strictSpecialDamage") && opts["piercing-blow"] && !heroMayPierce(weapon)) opts["piercing-blow"].available = false;
        return opts;
      };
      Hero._tkStrict = true;
    }
    // remember the Piercing Blow arithmetic of the attack card being created, then add it to the card
    const A = CONFIG.Actor.documentClass;
    if (A?.prototype?.createAttackResultChatMessage && !A.prototype._tkPierce) {
      const orig = A.prototype.createAttackResultChatMessage;
      A.prototype.createAttackResultChatMessage = async function (roll, options = {}) {
        try {
          const w = this.items.get(options.weapon?.id || options.weapon?._id);
          const feat = roll.getFeatDieResult(options), e = this.getEdge(options.specialSuccesses, w);
          const n = options?.specialSuccesses?.specialSuccessesToApply?.filter(s => s === "piercing-blow")?.length ?? 0;
          pending = { feat, base: e.base, per: n ? e.piercingBlowSpecialSuccessModifier / n : 0, n, total: e.total };
        } catch (err) { pending = null; }
        try { return await orig.call(this, roll, options); } finally { pending = null; }
      };
      A.prototype._tkPierce = true;
    }
  } catch (e) { console.error(MOD, "combat rules", e); }
});

let pending = null;
export function pierceNote(p) {
  const sum = p.feat + p.n * p.per, hit = p.feat >= p.total;
  const parts = p.n ? `Feat ${p.feat} + Pierce ${Array(p.n).fill(p.per).join(" + ")} = ${sum}` : `Feat ${p.feat}`;
  return `<p class="tk-pierce" style="margin:4px 0;padding:3px 6px;border-radius:4px;background:${hit ? "#f8d7d0" : "#ece6d8"}">
    ${hit ? "🩸" : "🛡"} ${parts} — Piercing Blow needs ${p.base}: <b>${hit ? "Piercing Blow → Protection roll" : "no Piercing Blow"}</b></p>`;
}
Hooks.on("preCreateChatMessage", (msg, data) => {
  if (!pending || !game.settings.get(MOD, "strictSpecialDamage")) return;
  const p = pending; pending = null;
  if (!String(data.content ?? "").length) return;
  msg.updateSource({ content: `${data.content}${pierceNote(p)}` });
});
