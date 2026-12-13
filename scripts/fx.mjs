// Table effects: cinematic handouts, a boss reveal, Eye / Gandalf moments, hit shakes, Piercing Blow and Wounded banners,
// Shadow vignettes, a dark aura on Miserable heroes, torchlight. Each screen reacts to the same documents (rolls,
// actor updates, chat cards), so nothing extra is sent over the network except "show this to everyone" (cinematic, boss).
import { MOD, SOCKET, isMainGM } from "./lib.mjs";

const IMG = { eye: "systems/tor2e/assets/images/eye-of-sauron.png", rune: "systems/tor2e/assets/images/chat-rune-of-gandalf.png" };
const SFX = { howl: "assets/audio/sfx/wolf-howls.ogg", drums: "assets/audio/sfx/militarydrumbeat.ogg", thunder: "assets/audio/sfx/thunder-01.ogg",
  horn: "sounds/combat/epic-start-horn.ogg" };

Hooks.once("init", () => {
  game.settings.register(MOD, "fx", { scope: "world", config: true, type: Boolean, default: true, name: "Table effects",
    hint: "Cinematic handouts, boss reveals, Eye/Gandalf moments, hit shakes, Piercing Blow/Wounded banners, Shadow vignettes, Miserable aura, torchlight." });
  game.settings.register(MOD, "fxLocal", { scope: "client", config: true, type: Boolean, default: true, name: "Table effects on this screen" });
  game.settings.register(MOD, "fxSound", { scope: "client", config: true, type: Boolean, default: true, name: "Effect sounds on this screen" });
});
const on = () => game.settings.get(MOD, "fx") && game.settings.get(MOD, "fxLocal");
function sound(src, volume = 0.7) {
  if (!src || !game.settings.get(MOD, "fxSound")) return;
  try { foundry.audio.AudioHelper.play({ src, volume, autoplay: true, loop: false }, false); } catch (e) { console.warn(MOD, e); }
}
function layer() {
  let el = document.getElementById("tk-fx");
  if (!el) { el = document.createElement("div"); el.id = "tk-fx"; document.body.append(el); }
  return el;
}
function overlay(cls, html, ms) {
  const el = document.createElement("div"); el.className = `tk-fx ${cls}`; el.innerHTML = html;
  layer().append(el);
  if (ms) setTimeout(() => { el.classList.add("tk-fx-out"); setTimeout(() => el.remove(), 900); }, ms);
  return el;
}

/* ---------- the effects ---------- */
export const effects = {
  cinematic({ src, title = "", caption = "", sfx = null, ms = 0 }) {
    document.querySelectorAll(".tk-fx-cine").forEach(e => e.remove());
    const el = overlay("tk-fx-cine", `<div class="tk-cine-img" style="background-image:url('${src}')"></div>
      ${title ? `<div class="tk-cine-title">${title}</div>` : ""}${caption ? `<div class="tk-cine-caption">${caption}</div>` : ""}
      <div class="tk-cine-hint">${game.user.isGM ? "click to close for everyone" : ""}</div>`, ms);
    el.addEventListener("click", () => { if (game.user.isGM) broadcast("close", {}); el.remove(); });
    sound(sfx, 0.6);
  },
  close() { document.querySelectorAll(".tk-fx-cine, .tk-fx-boss").forEach(e => e.remove()); },
  boss({ img, name, title = "", sfx = SFX.howl }) {
    overlay("tk-fx-boss", `<div class="tk-boss-img" style="background-image:url('${img}')"></div>
      <div class="tk-boss-name">${name}</div>${title ? `<div class="tk-boss-title">${title}</div>` : ""}`, 6500);
    shakeScreen(900, 14);
    sound(sfx, 0.9);
  },
  eye(who) {
    overlay("tk-fx-eye", `<img src="${IMG.eye}"><div class="tk-fx-label">The Eye is upon ${who}</div>`, 2600);
    sound(SFX.thunder, 0.35);
  },
  gandalf(who) { overlay("tk-fx-rune", `<img src="${IMG.rune}"><div class="tk-fx-label">${who}: Gandalf's rune!</div>`, 2400); },
  pierce(target) { overlay("tk-fx-banner tk-fx-pierce", `<span>PIERCING BLOW!</span><small>${target} — Protection roll</small>`, 2600); shakeScreen(500, 8); },
  wounded(name) { overlay("tk-fx-banner tk-fx-wound", `<span>WOUNDED</span><small>${name}</small>`, 2800); },
  shadow(name, n) { overlay("tk-fx-shadow", `<div class="tk-fx-label">${name} +${n} Shadow</div>`, 2600); },
  misery(name) { overlay("tk-fx-shadow tk-fx-deep", `<div class="tk-fx-label">${name} is Miserable</div>`, 3200); }
};
export function play(kind, data) { if (on() && effects[kind]) try { effects[kind](...(Array.isArray(data) ? data : [data])); } catch (e) { console.error(MOD, e); } }
/** show on every screen (GM only) */
export function broadcast(kind, data) {
  if (!game.user.isGM) return;
  game.socket.emit(SOCKET, { type: "fx", kind, data });
  play(kind, data);
}
Hooks.once("ready", () => game.socket.on(SOCKET, d => { if (d?.type === "fx") play(d.kind, d.data); }));

function shakeScreen(ms, px) {
  const b = document.getElementById("board"); if (!b) return;
  b.animate(Array.from({ length: 8 }, (_, i) => ({ transform: `translate(${(i % 2 ? 1 : -1) * px * (1 - i / 8)}px, ${(i % 3 - 1) * px / 2}px)` })).concat([{ transform: "none" }]),
    { duration: ms, easing: "ease-out" });
}
function shakeToken(actor) {
  for (const t of actor.getActiveTokens?.(true) ?? []) {
    const m = t.mesh; if (!m) continue;
    const x0 = m.position.x, t0 = performance.now();
    const tick = () => {
      const k = (performance.now() - t0) / 450;
      if (k >= 1 || m.destroyed) { if (!m.destroyed) m.position.x = x0; canvas.app.ticker.remove(tick); return; }
      m.position.x = x0 + Math.sin(k * 40) * 8 * (1 - k);
      m.tint = k < 0.5 ? 0xff7a7a : 0xffffff;
    };
    canvas.app.ticker.add(tick);
  }
}

/* ---------- triggers (every screen) ---------- */
const lastSeen = new Set();
Hooks.on("createChatMessage", message => {
  if (!on() || lastSeen.has(message.id)) return; lastSeen.add(message.id);
  if (!message.visible) return;
  const t = message.flags?.tor2e;
  if (t?.piercingShot) effects.pierce(t.target?.name ?? "");
  const roll = message.rolls?.[0], owner = roll?.data?.flavor?.owner;
  const actor = owner?.id ? game.actors.get(owner.id) : null;
  if (!roll || actor?.type !== "character") return;
  const feat = roll.dice.filter(d => d.constructor?.name === "TORFeatBaseDie").flatMap(d => d.results.filter(r => r.active !== false).map(r => r.result));
  if (feat.includes(11)) effects.eye(actor.name);
  else if (feat.includes(12)) effects.gandalf(actor.name);
});
Hooks.on("preUpdateActor", (actor, changes, options) => {
  options.tkBefore = { end: actor.type === "character" ? actor.system.resources?.endurance?.value : actor.system.endurance?.value,
    shadow: actor.type === "character" ? (actor.system.resources?.shadow?.temporary?.value ?? 0) : 0 };
});
Hooks.on("updateActor", (actor, changes, options) => {
  if (!on() || !options.tkBefore) return;
  const end = actor.type === "character" ? actor.system.resources?.endurance?.value : actor.system.endurance?.value;
  if (end < options.tkBefore.end) shakeToken(actor);
  if (actor.type === "character") {
    const sh = actor.system.resources?.shadow?.temporary?.value ?? 0;
    if (sh > options.tkBefore.shadow) effects.shadow(actor.name, sh - options.tkBefore.shadow);
  }
});
Hooks.on("createActiveEffect", effect => {
  if (!on()) return;
  const a = effect.parent; if (!(a instanceof Actor)) return;
  if (effect.statuses?.has?.("wounded")) effects.wounded(a.name);
  if (effect.statuses?.has?.("miserable")) effects.misery(a.name);
  for (const t of a.getActiveTokens?.(true) ?? []) t.renderFlags?.set?.({ refreshState: true });
});
Hooks.on("deleteActiveEffect", effect => { const a = effect.parent; for (const t of a?.getActiveTokens?.(true) ?? []) t.renderFlags?.set?.({ refreshState: true }); });

/* boss reveal: an adversary flagged as a boss entering a fight (Garaf) */
Hooks.on("createCombatant", combatant => {
  if (!isMainGM() || !game.settings.get(MOD, "fx")) return;
  const a = combatant.actor, boss = a?.getFlag(MOD, "boss"); if (!boss) return;
  broadcast("boss", { img: boss.img || a.img, name: a.name, title: boss.title ?? "", sfx: boss.sfx ?? SFX.howl });
});

/* Miserable heroes: a dark, slowly breathing aura under the token */
Hooks.on("refreshToken", token => {
  const a = token.actor, show = on() && a?.type === "character" && a.statuses?.has?.("miserable");
  let aura = token.tkAura;
  if (!show) { if (aura && !aura.destroyed) aura.visible = false; return; }
  if (!aura || aura.destroyed) {
    aura = token.tkAura = new PIXI.Graphics(); token.addChildAt(aura, 0);
    const t0 = performance.now();
    aura.tkTick = () => { if (aura.destroyed) return canvas.app.ticker.remove(aura.tkTick); aura.alpha = 0.45 + 0.25 * Math.sin((performance.now() - t0) / 600); };
    canvas.app.ticker.add(aura.tkTick);
  }
  const w = token.w, h = token.h;
  aura.clear(); aura.beginFill(0x120018, 0.85); aura.drawEllipse(w / 2, h / 2, w * 0.62, h * 0.62); aura.endFill();
  aura.filters = [new PIXI.BlurFilter(18)]; aura.visible = true;
});

/* torchlight: a flickering warm vignette on scenes flagged for it (caves) */
function torch() {
  document.getElementById("tk-torch")?.remove();
  if (!on() || !canvas.scene?.getFlag(MOD, "torch")) return;
  const el = document.createElement("div"); el.id = "tk-torch"; layer().append(el);
}
Hooks.on("canvasReady", torch);
Hooks.on("updateScene", (s, ch) => { if (s.id === canvas.scene?.id && foundry.utils.hasProperty(ch, `flags.${MOD}`)) torch(); });

/* ---------- GM tools ---------- */
export async function atmosphere() {
  if (!game.user.isGM || !canvas.scene) return;
  const { DialogV2 } = foundry.applications.api, sc = canvas.scene;
  const weathers = Object.entries(CONFIG.weatherEffects ?? {}).map(([k, v]) => [k, game.i18n.localize(v.label ?? k)]);
  const dark = sc.environment?.darknessLevel ?? sc.darkness ?? 0;
  const f = await DialogV2.prompt({ window: { title: `Atmosphere — ${sc.name}` },
    content: `<div class="form-group"><label>Weather</label><select name="w"><option value="">None</option>${weathers.map(([k, l]) => `<option value="${k}"${sc.weather === k ? " selected" : ""}>${l}</option>`).join("")}</select></div>
      <div class="form-group"><label>Darkness (0–1)</label><input type="number" name="d" min="0" max="1" step="0.1" value="${dark}"></div>
      <div class="form-group"><label>Torchlight vignette (caves)</label><input type="checkbox" name="t" ${sc.getFlag(MOD, "torch") ? "checked" : ""}></div>`,
    ok: { label: "Apply", callback: (e, b) => ({ w: b.form.elements.w.value, d: Number(b.form.elements.d.value) || 0, t: b.form.elements.t.checked }) }, rejectClose: false });
  if (!f) return;
  await sc.update({ weather: f.w, "environment.darknessLevel": f.d, [`flags.${MOD}.torch`]: f.t });
}
export async function showPicture(src = null, title = "") {
  if (!game.user.isGM) return;
  if (!src) {
    const FP = foundry.applications.apps.FilePicker.implementation;
    src = await new Promise(res => new FP({ type: "image", callback: p => res(p) }).render(true));
    if (!src) return;
  }
  broadcast("cinematic", { src, title });
}
export { SFX };
