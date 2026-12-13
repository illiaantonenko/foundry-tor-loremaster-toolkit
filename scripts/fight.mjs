// Fights (Core p.93-103): set up an encounter in one dialog, a stance board (moving a hero's token into a ring sets
// its stance during close combat) and a panel of the adversaries' Fell abilities.
import { MOD, DialogV2, esc, gmIds, isMainGM, community, heroPicker, wirePicker, picked, noneWarn, heroesOfCompany, shadowTest } from "./lib.mjs";

const STANCES = ["Tor2eRearwardStance", "Tor2eDefensiveStance", "Tor2eOpenStance", "Tor2eForwardStance"];
const STANCE_LABEL = { Tor2eRearwardStance: "Rearward", Tor2eDefensiveStance: "Defensive", Tor2eOpenStance: "Open", Tor2eForwardStance: "Forward" };
// rings of the Starter Set combat board, as fractions of the scene width (centre in fractions of width/height)
export const DEFAULT_BOARD = { cx: 0.5, cy: 0.4984, rings: [0.106, 0.164, 0.2245, 0.282, 0.3495] };
const stanceApi = () => import("/systems/tor2e/modules/combat/Tor2eStance.js");

/* ---------- stance board ---------- */
export const boardOf = scene => scene?.getFlag(MOD, "stanceBoard") ?? null;
/** ring under a scene point: 0 Rearward … 3 Forward, 4 = foes standing back, null = off the board */
export function ringAt(scene, x, y, b = boardOf(scene)) {
  if (!b) return null;
  const d = scene.dimensions, cx = d.sceneX + b.cx * d.sceneWidth, cy = d.sceneY + b.cy * d.sceneHeight;
  const r = Math.hypot(x - cx, y - cy) / d.sceneWidth;
  const i = b.rings.findIndex(edge => r <= edge);
  return i === -1 ? null : i;
}
export async function setStance(combatant, cls) {
  const { Tor2eStance } = await stanceApi();
  const stance = Tor2eStance.from(cls)?.toJSON(); if (!stance) return false;
  const data = combatant.getCombatData();
  if (data?.stance?.class === cls) return false;
  for (const o of data?.engagedWith ?? []) {   // as the system's token HUD does: engaged foes follow the hero's stance
    const oc = combatant.combat.combatants.get(o.tokenId) ?? combatant.combat.combatants.find(c => c.id === o.tokenId);
    if (oc) await oc.setCombatantStance(stance);
  }
  await combatant.setCombatantStance(stance);
  return true;
}
Hooks.on("updateToken", async (token, changes) => {
  if (!isMainGM() || !("x" in changes || "y" in changes)) return;
  const scene = token.parent, b = boardOf(scene); if (!b) return;
  const combat = game.combats.find(c => c.combatants.some(x => x.tokenId === token.id) && c.getFlag("tor2e", "step")?.class === "Tor2eCloseCombatStep");
  if (!combat) return;   // stances are chosen in close combat
  const cb = combat.combatants.find(c => c.tokenId === token.id);
  if (!cb || token.actor?.type !== "character") return;
  const gs = scene.grid.size, x = changes.x ?? token.x, y = changes.y ?? token.y;   // the document may still hold the old position
  const ring = ringAt(scene, x + (token.width * gs) / 2, y + (token.height * gs) / 2, b);
  if (ring === null || ring > 3) return;
  try {
    if (await setStance(cb, STANCES[ring])) ui.notifications.info(`${token.name}: ${STANCE_LABEL[STANCES[ring]]} stance`);
  } catch (e) { console.error(MOD, e); }
});
export async function markStanceBoard(scene = canvas.scene) {
  await scene.setFlag(MOD, "stanceBoard", DEFAULT_BOARD);
  ui.notifications.info(`${scene.name} is now a stance board: moving a hero's token into a ring sets its stance in close combat.`);
}

/* ---------- set up a fight ---------- */
function ringPoint(scene, ring, angleDeg, b = boardOf(scene) ?? DEFAULT_BOARD) {
  const d = scene.dimensions, inner = ring ? b.rings[ring - 1] : 0, outer = b.rings[ring];
  const r = ((inner + outer) / 2) * d.sceneWidth, a = angleDeg * Math.PI / 180;
  return { x: d.sceneX + b.cx * d.sceneWidth + r * Math.cos(a), y: d.sceneY + b.cy * d.sceneHeight + r * Math.sin(a) };
}
/** preset (optional): { title, note, scene: id|name, heroes: [ids] | "all", foes: [[actor name|id, count]], att: bool, clear, activate } */
export async function setupFight(preset = {}) {
  if (!game.user.isGM) return;
  const scenes = game.scenes.contents;
  const board = (preset.scene && (game.scenes.get(preset.scene) ?? game.scenes.getName(preset.scene))) ?? scenes.find(s => boardOf(s)) ?? scenes.find(s => /stance|combat/i.test(s.name));
  const foes = game.actors.filter(a => a.type === "adversary").sort((a, b) => a.name.localeCompare(b.name));
  const want = new Map((preset.foes ?? []).map(([k, n]) => [(game.actors.get(k) ?? game.actors.getName(k))?.id, n]).filter(([id]) => id));
  const allHeroes = heroesOfCompany().map(a => a.id), preHeroes = preset.heroes === "all" ? allHeroes : preset.heroes;
  const f = await DialogV2.prompt({ window: { title: preset.title ?? "Set up a fight" }, position: { width: 520 },
    content: `${preset.note ? `<p style="background:#0001;padding:4px 6px;border-radius:4px">${preset.note}</p>` : ""}<div class="form-group"><label>Scene</label><select name="scene">${scenes.map(s => `<option value="${s.id}"${s === board ? " selected" : ""}>${esc(s.name)}</option>`).join("")}</select></div>
      ${heroPicker(heroesOfCompany(), "Heroes")}
      <fieldset><legend>Adversaries (how many of each)</legend><div style="max-height:220px;overflow:auto">
        ${foes.map(a => `<div class="form-group" style="margin:2px 0"><label>${esc(a.name)} <span style="opacity:.6">(${a.system.isHateMode?.value ? "Hate" : "Resolve"} ${a.system.hate?.value ?? "?"})</span></label>
          <input type="number" name="foe-${a.id}" value="${want.get(a.id) ?? 0}" min="0" max="20" style="max-width:60px"></div>`).join("")}</div>
        <p style="opacity:.7;font-size:.85em">Only adversaries in the world's Actors are listed — drag others in from the Bestiary first.</p></fieldset>
      <div class="form-group"><label>Who attacks?</label><select name="att"><option value="false">The adversaries attack (heroes defend)</option><option value="true"${preset.att ? " selected" : ""}>The heroes attack</option></select></div>
      <div class="form-group"><label>Clear the scene first (other tokens and its old encounter)</label><input type="checkbox" name="clear" checked></div>
      <div class="form-group"><label>Show the scene to players</label><input type="checkbox" name="activate" checked></div>`,
    render: (e, d) => { wirePicker(d); if (preHeroes) { d.element.querySelectorAll("input[name=h]").forEach(c => { c.checked = preHeroes.includes(c.value); }); d.element.dispatchEvent(new Event("change")); } },
    ok: { label: "Set up", callback: (e, b) => { const heroes = picked(b); if (!heroes.length) return noneWarn(); const el = b.form.elements;
      return { scene: el.scene.value, heroes, att: el.att.value === "true", clear: el.clear.checked, activate: el.activate.checked,
        foes: foes.map(a => [a.id, Number(el[`foe-${a.id}`].value) || 0]).filter(([, n]) => n > 0) }; } },
    rejectClose: false });
  if (!f) return;
  if (!f.foes.length) return ui.notifications.warn("Add at least one adversary.");
  const scene = game.scenes.get(f.scene);
  if (f.clear && scene.tokens.size) await scene.deleteEmbeddedDocuments("Token", scene.tokens.map(t => t.id));
  if (f.clear) for (const c of game.combats.filter(c => c.scene?.id === scene.id)) await c.delete();
  if (canvas.scene?.id !== scene.id) { await scene.view(); await new Promise(r => setTimeout(r, 1500)); }
  const gs = scene.grid.size, place = async (actor, p) => {
    const td = (await actor.getTokenDocument({ x: p.x - gs / 2, y: p.y - gs / 2 })).toObject();
    return td;
  };
  const spread = (n, i, from, to) => n === 1 ? (from + to) / 2 : from + ((to - from) * i) / (n - 1);
  const tokens = [];
  const heroes = f.heroes.map(id => game.actors.get(id));
  heroes.forEach((a, i) => tokens.push([a, ringPoint(scene, 2, spread(heroes.length, i, 200, 340))]));
  const list = f.foes.flatMap(([id, n]) => Array.from({ length: n }, () => game.actors.get(id)));
  list.forEach((a, i) => tokens.push([a, ringPoint(scene, 4, spread(list.length, i, 20, 160))]));
  const data = [];
  for (const [a, p] of tokens) data.push(await place(a, p));
  const created = await scene.createEmbeddedDocuments("Token", data);
  if (f.activate && !scene.active) await scene.activate();
  const combat = await Combat.implementation.create({ scene: scene.id, active: true });
  await combat.createEmbeddedDocuments("Combatant", created.map(t => ({ tokenId: t.id, actorId: t.actorId, sceneId: scene.id, hidden: t.hidden })));
  await combat.setFlag("tor2e", "attackers", f.att);
  // the system puts every hero in Rearward by default; start them in Open (chosen again each round)
  for (const c of combat.combatants.filter(c => c.actor?.type === "character")) { try { await setStance(c, "Tor2eOpenStance"); } catch (e) { console.warn(MOD, e); } }
  await combat.activate();
  await ChatMessage.create({ speaker: { alias: "Combat" }, whisper: gmIds(), content: `<div class="tk-card"><h3>Fight set up</h3>
    <p>${heroes.map(a => esc(a.name)).join(", ")} vs ${f.foes.map(([id, n]) => `${n}× ${esc(game.actors.get(id).name)}`).join(", ")}.
    ${f.att ? "The heroes attack." : "The adversaries attack — heroes defend."}</p>
    <p>Next (Core p.94): <b>Preparation</b> — the tracker is on the first step; then the Opening Volley and close combat.
    ${boardOf(scene) ? "In close combat, drag each hero into a ring to choose its stance." : ""}</p></div>` });
  ui.combat?.render?.(true);
  return combat;
}

/* ---------- Fell abilities ---------- */
const { ApplicationV2 } = foundry.applications.api;
export class FellPanel extends ApplicationV2 {
  static DEFAULT_OPTIONS = { id: "tor2e-fell", window: { title: "Fell abilities", icon: "fa-solid fa-skull" }, position: { width: 420, top: 90, left: 140 },
    classes: ["tor2e-toolkit", "fell-panel"] };
  async _renderHTML() {
    const hasFoes = c => c?.combatants.some(x => x.actor?.type === "adversary");
    const combat = hasFoes(game.combat) ? game.combat : game.combats.filter(hasFoes).at(-1);
    this.combat = combat;
    const foes = (combat?.combatants.contents ?? []).filter(c => c.actor?.type === "adversary" && !c.defeated);
    const div = document.createElement("div");
    div.innerHTML = foes.length ? foes.map(c => {
      const a = c.actor, pts = a.system.hate ?? {}, word = a.system.isHateMode?.value ? "Hate" : "Resolve";
      const fell = a.items.filter(i => i.type === "fell-ability");
      return `<section style="margin-bottom:8px"><h3 style="margin:0">${esc(c.name)} <span style="opacity:.7;font-size:.8em">${word} ${pts.value}/${pts.max}</span></h3>
        ${fell.map(i => `<div style="display:flex;gap:6px;align-items:flex-start;margin:3px 0"><button type="button" data-use="${c.id}|${i.id}" style="flex:0 0 auto">${i.system.cost?.value ? `−${i.system.cost.value}` : "use"}</button>
          <div><b>${esc(i.name)}</b><div style="font-size:.85em;opacity:.85">${(i.system.description?.value ?? "").replace(/<p style="opacity:.6">.*?<\/p>/g, "")}</div></div></div>`).join("") || `<p style="opacity:.6">No Fell abilities.</p>`}</section>`;
    }).join("") : `<p>No adversaries in the current combat.</p>`;
    return div;
  }
  _replaceHTML(result, content) { content.replaceChildren(result); }
  _onRender() {
    this.element.querySelectorAll("[data-use]").forEach(b => b.addEventListener("click", async () => {
      const [cid, iid] = b.dataset.use.split("|"); await useFell(this.combat?.combatants.get(cid), iid); this.render();
    }));
  }
}
export function openFellPanel() { return new FellPanel().render({ force: true }); }
Hooks.on("updateActor", a => { if (a.type === "adversary") foundry.applications.instances.get("tor2e-fell")?.render(); });
Hooks.on("updateCombat", () => foundry.applications.instances.get("tor2e-fell")?.render());

/** spend the cost and apply what can be applied; always posts the ability to chat */
export async function useFell(combatant, itemId) {
  const a = combatant?.actor, item = a?.items.get(itemId); if (!item) return;
  const cost = Number(item.system.cost?.value) || 0, pts = a.system.hate?.value ?? 0, word = a.system.isHateMode?.value ? "Hate" : "Resolve";
  if (cost > pts) return ui.notifications.warn(`${combatant.name} has only ${pts} ${word}.`);
  if (cost) await a.update({ "system.hate.value": pts - cost });
  const text = (item.system.description?.value ?? "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  const done = [];
  // "restore N Hate/Resolve to all other …"
  const m = text.match(/restore (\d+) (?:Hate|Resolve)[^.]*?all other/i);
  if (m) {
    const n = Number(m[1]);
    for (const c of combatant.combat.combatants) {
      const o = c.actor; if (!o || c === combatant || o.type !== "adversary" || c.defeated) continue;
      if (o === a) continue;
      const h = o.system.hate; const nv = Math.min(h.max, h.value + n);
      if (nv !== h.value) { await o.update({ "system.hate.value": nv }); done.push(`${esc(c.name)} ${h.value}→${nv}`); }
    }
  }
  // "gain N Shadow (Dread)" → a Shadow test with those points
  const sh = text.match(/gain (\d+) Shadow(?: points?)? \((Dread|Sorcery|Greed)\)/i);
  if (sh) shadowTest({ src: sh[2].toLowerCase(), pts: Number(sh[1]) });
  await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ token: combatant.token }), whisper: gmIds(),
    content: `<div class="tk-card"><h3>${esc(item.name)}</h3><p>${esc(text)}</p>${cost ? `<p>−${cost} ${word} (now ${pts - cost})</p>` : ""}${done.length ? `<p><b>Applied:</b> ${done.join(", ")}</p>` : ""}${sh ? `<p>Shadow test (${sh[2]}, ${sh[1]}) opened.</p>` : ""}</div>` });
  return { cost, done };
}
