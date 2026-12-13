// Combat Assistant (Core p.93-103): one window per combatant showing where the fight is, what the stance does, what the
// hero can do now (and why not), the stance's Combat Task, secondary actions and reminders. Opens by itself on the
// current combatant's turn for the GM, the TV account and the hero's owner; also from the combat tracker.
import { MOD, esc, gmIds, rollStat, attacksThisRound, roundKey, removeHelmFromCard } from "./lib.mjs";
import { setStance } from "./fight.mjs";

const { ApplicationV2 } = foundry.applications.api;
const ST = {
  Tor2eForwardStance: { name: "Forward", icon: "fa-solid fa-angles-up",
    fx: "Your attacks gain (1d). Close-combat attacks against you also gain (1d).", task: ["Intimidate Foe", "skill:awe"],
    taskFx: "Success: foes with Might 1 are Weary this round; 1 icon: also Might 2; 2+ icons: every foe." },
  Tor2eOpenStance: { name: "Open", icon: "fa-solid fa-equals",
    fx: "No bonus, no penalty.", task: ["Rally Comrades", "skill:enhearten"],
    taskFx: "Only one hero per round. Success: heroes in Forward gain (1d) next round; 1 icon: also Open; 2+: all close-combat heroes." },
  Tor2eDefensiveStance: { name: "Defensive", icon: "fa-solid fa-shield-halved",
    fx: "Close-combat attacks against you lose (1d). Your attacks lose (1d) for each foe engaging you.", task: ["Protect Companion", "skill:athletics"],
    taskFx: "Success: the next attack on the companion you protect loses (1d), +1d per icon." },
  Tor2eRearwardStance: { name: "Rearward", icon: "fa-solid fa-bullseye",
    fx: "Ranged weapons only; only ranged attacks can target you. You cannot be engaged.", task: ["Prepare Shot", "skill:scan"],
    taskFx: "Success: (1d) on your next ranged attack, +1d per icon." }
};
const STEP = { Tor2eInitiativeStep: "Preparation", Tor2eOpeningVolleyStep: "Opening Volley", Tor2eCloseCombatStep: "Close combat" };

Hooks.once("init", () => {
  game.settings.register(MOD, "assistantAuto", { scope: "world", config: true, type: Boolean, default: true,
    name: "Combat Assistant opens on each turn", hint: "On every turn the assistant opens for the GM, the TV account and the owner of the hero whose turn it is." });
});

/* ---------- analysis (pure-ish, used by the window and the tests) ---------- */
const alive = c => c.actor && !c.defeated && !c.actor.statuses?.has?.("dead");
const isRanged = w => !!w.system.ranged?.value || /thrown|throw/i.test(w.system.notes?.value ?? "");
export function analyse(combat, combatant) {
  const a = combatant.actor, hero = a.type === "character";
  const data = combatant.getCombatData?.() ?? {}, stanceCls = data.stance?.class ?? "Tor2eOpenStance";
  const step = combat.getFlag("tor2e", "step")?.class ?? "Tor2eInitiativeStep";
  const all = combat.combatants.filter(alive), heroes = all.filter(c => c.actor.type === "character"), foes = all.filter(c => c.actor.type === "adversary");
  const engaged = (data.engagedWith ?? []).map(e => combat.combatants.get(e.tokenId) ?? combat.combatants.find(c => c.tokenId === e.tokenId)).filter(Boolean).filter(alive);
  const out = { hero, step, stepName: STEP[step] ?? step, round: combat.round, stance: stanceCls, engaged, notes: [] };
  if (!hero) return out;
  const res = a.system.resources, load = a.system.load?.value ?? a.system.resources?.load?.value ?? 0;
  out.weary = a.getWeary?.(); out.wounded = a.statuses?.has?.("wounded");
  out.endurance = res.endurance; out.hope = res.hope; out.load = load;
  // Rearward allowed? foes ≤ 2 × heroes and two close-combat heroes for each archer (Core p.96)
  const rearNow = heroes.filter(c => c !== combatant && c.getCombatData?.()?.stance?.class === "Tor2eRearwardStance").length;
  const closeOthers = heroes.filter(c => c !== combatant && c.getCombatData?.()?.stance?.class !== "Tor2eRearwardStance").length;
  out.rearward = foes.length > heroes.length * 2 ? `too many foes (${foes.length} > 2 × ${heroes.length} heroes)`
    : closeOthers < (rearNow + 1) * 2 ? `needs two companions in close combat for each hero in Rearward (${closeOthers} available)` : null;
  // weapons: may I attack with it now?
  const strengthTn = a.extendedData?.getTn?.("strength") ?? null;
  const k = roundKey(combat, a);
  out.weapons = a.items.filter(i => i.type === "weapon" && i.system.equipped?.value).map(w => {
    let why = null; const ranged = isRanged(w);
    if (step === "Tor2eInitiativeStep") why = "the fight has not started (Preparation)";
    else if (step === "Tor2eOpeningVolleyStep") { if (!ranged) why = "Opening Volley: only bows and thrown weapons"; }
    else if (stanceCls === "Tor2eRearwardStance" && !ranged) why = "Rearward: ranged weapons only";
    else if (stanceCls !== "Tor2eRearwardStance" && ranged) why = "no shooting in close combat — take Rearward to use it";
    if (!why && attacksThisRound.get(k)) why = "already attacked this round (one main action)";
    return { id: w.id, name: w.name, why, ranged };
  });
  out.targets = (step === "Tor2eCloseCombatStep" && stanceCls !== "Tor2eRearwardStance" ? (engaged.length ? engaged : foes) : foes)
    .map(c => ({ id: c.id, tokenId: c.tokenId, name: c.name, tn: strengthTn != null ? strengthTn + (Number(c.actor.system.parry?.value) || 0) : null }));
  // advice
  const n = engaged.length;
  if (stanceCls === "Tor2eRearwardStance" && out.rearward) out.notes.push(`Rearward is not allowed now: ${out.rearward}. Choose a close-combat stance.`);
  if (step === "Tor2eCloseCombatStep") {
    if (stanceCls === "Tor2eDefensiveStance" && n > 1) out.notes.push(`Defensive with ${n} foes on you: your attack loses ${n}d — consider Open or Forward to hit, or keep it to survive.`);
    if (stanceCls === "Tor2eForwardStance" && n > 1) out.notes.push(`Forward with ${n} foes on you: each of them gains (1d) against you.`);
    if (n > 3) out.notes.push("More than three human-sized foes cannot engage one hero.");
  }
  if (out.weary) out.notes.push("Weary: Success dice showing 1–3 count as 0. Take off your helm (Load) or step back to Defensive/Rearward.");
  else if (res.endurance.value <= load + 3) out.notes.push(`Endurance ${res.endurance.value} is close to your Load ${load}: at or below it you become Weary.`);
  if (out.wounded) out.notes.push("Wounded: another Wound or a Piercing Blow that fails Protection makes you Dying.");
  if (res.hope.value > 0) out.notes.push(`Hope ${res.hope.value}: spend 1 Hope on a roll for (1d) — more if you are Inspired.`);
  return out;
}

/* ---------- the window ---------- */
export class Assistant extends ApplicationV2 {
  static DEFAULT_OPTIONS = { id: "tk-assistant", classes: ["tor2e-toolkit", "tk-assistant"], window: { title: "Combat Assistant", icon: "fa-solid fa-khanda", resizable: true },
    position: { width: 440, top: 60, left: 90 } };
  combatantId = null;
  get combat() { return game.combats.find(c => c.combatants.has(this.combatantId)) ?? game.combat; }
  async _renderHTML() {
    const div = document.createElement("div"), combat = this.combat, cb = combat?.combatants.get(this.combatantId) ?? combat?.combatant;
    if (!combat || !cb?.actor) { div.innerHTML = "<p>No fight in progress.</p>"; return div; }
    this.combatantId = cb.id;
    const x = analyse(combat, cb), a = cb.actor, mine = a.isOwner;
    const head = `<div class="tk-a-head"><img src="${esc(a.img)}"><div><h2>${esc(cb.name)}</h2>
      <div class="tk-a-sub">${x.stepName}${x.step === "Tor2eCloseCombatStep" ? ` · round ${x.round}` : ""}${x.hero ? ` · <b>${ST[x.stance]?.name ?? "—"}</b>` : ""}</div>
      ${x.hero ? `<div class="tk-a-sub">Endurance <b>${x.endurance.value}</b>/${x.endurance.max} · Load ${x.load} · Hope <b>${x.hope.value}</b>${x.weary ? " · <b style='color:#b03a2e'>Weary</b>" : ""}${x.wounded ? " · <b style='color:#b03a2e'>Wounded</b>" : ""}</div>` : ""}</div></div>`;
    if (!x.hero) { div.innerHTML = head + this.foeHtml(combat, cb, x); return div; }
    const stanceRows = Object.entries(ST).map(([cls, s]) => {
      const blocked = cls === "Tor2eRearwardStance" && x.rearward && x.stance !== cls ? x.rearward : null;
      return `<div class="tk-a-stance ${x.stance === cls ? "on" : ""}"><button type="button" data-stance="${cls}" ${blocked || !mine || x.step !== "Tor2eCloseCombatStep" ? "disabled" : ""} title="${esc(blocked ?? "")}"><i class="${s.icon}"></i> ${s.name}</button>
        <span>${s.fx}${blocked ? `<br><i>Not now: ${esc(blocked)}</i>` : ""}</span></div>`;
    }).join("");
    const atk = x.weapons.map(w => `<div class="tk-a-row"><span><b>${esc(w.name)}</b>${w.ranged ? " (ranged)" : ""}${w.why ? `<br><i>${esc(w.why)}</i>` : ""}</span>
      ${w.why ? "" : x.targets.map(t => `<button type="button" data-attack="${w.id}|${t.tokenId}" ${mine ? "" : "disabled"}>⚔ ${esc(t.name)}${t.tn ? ` <small>TN ${t.tn}</small>` : ""}</button>`).join("")}</div>`).join("") || "<p>No weapon equipped.</p>";
    const s = ST[x.stance];
    const task = x.step === "Tor2eCloseCombatStep" && s ? `<div class="tk-a-row"><span><b>${s.task[0]}</b> (${s.task[1].split(":")[1].toUpperCase()}): ${s.taskFx}</span>
      <button type="button" data-task ${mine ? "" : "disabled"}>🎲 Try it</button></div>` : "";
    div.innerHTML = head + `
      ${x.step === "Tor2eInitiativeStep" ? `<p class="tk-a-note">Preparation: if anyone is ambushed, every hero rolls AWARENESS (fail = no Opening Volley, no first round); to ambush, everyone needs STEALTH. <button type="button" data-ambush>🎲 Awareness for all</button></p>` : ""}
      ${x.step === "Tor2eOpeningVolleyStep" ? `<p class="tk-a-note">Opening Volley: anyone with a bow or a throwing weapon shoots once; a hero who sees it coming doubles the shield's Parry.</p>` : ""}
      ${x.notes.map(n => `<p class="tk-a-note">💡 ${esc(n)}</p>`).join("")}
      <h3>Stance <small>(chosen at the start of each round)</small></h3>${stanceRows}
      <h3>Main action</h3>${atk}${task}
      ${x.step === "Tor2eCloseCombatStep" ? `<div class="tk-a-row"><span><b>Battle roll</b> (BATTLE): gain an advantage, remove a complication, or impose one on the next attack against you; +1 hero per icon.</span><button type="button" data-battle ${mine ? "" : "disabled"}>🎲</button></div>
      <div class="tk-a-row"><span><b>Escape</b>: from Rearward just leave; from Defensive make an attack roll — success means you get away (no damage).</span></div>` : ""}
      <h3>Secondary action</h3>
      <div class="tk-a-row"><span>Take off the helm (its Load stops counting), drop the shield, draw a weapon, step forward or back.</span><button type="button" data-helm ${mine ? "" : "disabled"}>🪖 Helm off</button></div>
      <h3>When you are hit</h3><p class="tk-a-small">Once per round you may be <b>knocked back</b>: halve the Endurance lost, but spend your next main action recovering. Endurance ≤ Load → Weary; 0 → unconscious. A Piercing Blow means a Protection roll against the weapon's Injury.</p>`;
    return div;
  }
  foeHtml(combat, cb, x) {
    const a = cb.actor, word = a.system.isHateMode?.value ? "Hate" : "Resolve";
    const targets = (x.engaged.length ? x.engaged : combat.combatants.filter(c => alive(c) && c.actor.type === "character")).map(c => {
      let tn = null; try { tn = a.extendedData?._computeTN?.(c.token?.object) ?? null; } catch {}
      return `${esc(c.name)}${tn ? ` (TN ${tn})` : ""}`; }).join(", ");
    const weapons = a.items.filter(i => i.type === "weapon" && i.system.equipped?.value).map(w => `${esc(w.name)} ${w.system.damage?.value}/${w.system.injury?.value}${w.system.notes?.value ? ` — ${esc(w.system.notes.value)}` : ""}`).join("<br>");
    return `<p class="tk-a-note">${x.engaged.length ? "Engaged with" : "Can attack"}: ${targets || "—"}. Ranged foes standing back act last.</p>
      <h3>Weapons <small>(Heavy Blow always + listed options)</small></h3><p>${weapons}</p>
      <h3>${word} ${a.system.hate?.value}/${a.system.hate?.max} · Might ${a.system.might?.value}</h3>
      <p class="tk-a-small">Spend 1 ${word} for (1d) on a roll (up to Might per round) or for a Fell ability. At 0 ${word} the foe is Weary.${word === "Resolve" ? " Killing a foe with Resolve may be a Misdeed." : ""}</p>
      <button type="button" data-fell>💀 Fell abilities</button>`;
  }
  _replaceHTML(result, content) { content.replaceChildren(result); }
  _onRender() {
    const el = this.element, combat = this.combat, cb = combat?.combatants.get(this.combatantId), a = cb?.actor;
    if (!a) return;
    el.querySelectorAll("[data-stance]").forEach(b => b.addEventListener("click", async () => { await setStance(cb, b.dataset.stance); this.render(); }));
    el.querySelectorAll("[data-attack]").forEach(b => b.addEventListener("click", async () => {
      const [wid, tokenId] = b.dataset.attack.split("|"), w = a.items.get(wid), tok = canvas.tokens.get(tokenId);
      if (!tok) return ui.notifications.warn("That foe is not on this scene.");
      tok.setTarget(true, { releaseOthers: true, groupSelection: false });
      await a.attackOpponentWith(w.name);
      this.render();
    }));
    el.querySelector("[data-task]")?.addEventListener("click", () => this.combatTask(combat, cb));
    el.querySelector("[data-battle]")?.addEventListener("click", () => this.rollAndExplain(cb, "skill:battle", "Battle roll",
      r => r.success ? `Advantage or complication as described${r.icons ? `, for ${1 + r.icons} heroes` : ""}.` : "No effect."));
    el.querySelector("[data-helm]")?.addEventListener("click", () => removeHelmFromCard({ content: `<table class="tor2e-gc-chatreports-table"><img src="${a.img}">Remove the helm</table>`, speaker: { actor: a.id } }));
    el.querySelector("[data-ambush]")?.addEventListener("click", () => game.tor2eToolkit.requestRolls({ ref: "skill:awareness", title: "Ambush! — AWARENESS",
      note: "Those who fail are caught off-guard: no Opening Volley and no action in the first close-combat round.",
      heroes: combat.combatants.filter(c => c.actor?.type === "character").map(c => c.actorId) }));
    el.querySelector("[data-fell]")?.addEventListener("click", () => game.tor2eToolkit.fight.openFellPanel());
  }
  async combatTask(combat, cb) {
    const x = analyse(combat, cb), s = ST[x.stance]; if (!s) return;
    if (x.stance === "Tor2eOpenStance") {
      const k = `${combat.id}:${combat.round}`, done = combat.getFlag(MOD, "rally");
      if (done === k) return ui.notifications.warn("Someone already tried to Rally Comrades this round.");
      if (game.user.isGM) await combat.setFlag(MOD, "rally", k);
    }
    const fx = {
      Tor2eForwardStance: r => !r.success ? "The foes hold firm." : r.icons >= 2 ? "Every foe is Weary this round." : r.icons === 1 ? "Foes with Might 1 or 2 are Weary this round." : "Foes with Might 1 are Weary this round.",
      Tor2eOpenStance: r => !r.success ? "No effect." : r.icons >= 2 ? "All heroes in close combat gain (1d) next round." : r.icons === 1 ? "Heroes in Forward and Open gain (1d) next round." : "Heroes in Forward gain (1d) next round.",
      Tor2eDefensiveStance: r => r.success ? `The next attack on the protected companion loses ${1 + r.icons}d.` : "The protection fails.",
      Tor2eRearwardStance: r => r.success ? `+${1 + r.icons}d on your next ranged attack.` : "No better shot this time."
    }[x.stance];
    return this.rollAndExplain(cb, s.task[1], s.task[0], fx);
  }
  async rollAndExplain(cb, ref, label, fx) {
    const r = await rollStat(cb.actor, ref); if (!r) return;
    await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor: cb.actor }),
      content: `<div class="th-card"><h3>${esc(label)}</h3><p>${esc(cb.name)}: ${r.success ? "✅" : "❌"}${r.icons ? ` ${"ᚱ".repeat(r.icons)}` : ""} — <b>${esc(fx(r))}</b></p></div>` });
  }
}

let app = null;
export function openAssistant(combatantId = null) {
  app ??= new Assistant();
  if (combatantId) app.combatantId = combatantId;
  else if (!app.combatantId) app.combatantId = game.combat?.combatant?.id ?? null;
  return app.render({ force: true });
}
const refresh = () => { if (app?.rendered) app.render(); };
Hooks.on("updateCombat", (combat, changes) => {
  refresh();
  if (!("turn" in changes || "round" in changes) || !game.settings.get(MOD, "assistantAuto")) return;
  const cb = combat.combatant; if (!cb?.actor) return;
  const me = game.user, tv = !!me.getFlag(MOD, "tv");
  const show = me.isGM || tv || (cb.actor.type === "character" && cb.actor.testUserPermission(me, "OWNER"));
  if (show) { app ??= new Assistant(); app.combatantId = cb.id; app.render({ force: true }); }
});
Hooks.on("updateCombatant", refresh);
Hooks.on("updateActor", refresh);
Hooks.on("createChatMessage", refresh);
// a button in the combat tracker for everyone
Hooks.on("renderCombatTracker", (tracker, html) => {
  const el = html instanceof HTMLElement ? html : html?.[0]; if (!el || el.querySelector(".tk-assist-btn")) return;
  const b = document.createElement("button"); b.type = "button"; b.className = "tk-assist-btn"; b.innerHTML = '<i class="fa-solid fa-khanda"></i> Combat Assistant';
  b.style.cssText = "margin:4px;width:calc(100% - 8px)";
  b.addEventListener("click", () => openAssistant());
  (el.querySelector(".combat-tracker-header, header") ?? el).prepend(b);
});
