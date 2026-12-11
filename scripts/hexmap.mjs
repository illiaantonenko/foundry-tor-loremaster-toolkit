// Hex map: region/terrain data painted over a journey map, routes and journey automation (Core p.108-116).
// Geometry is our own (pointy-top hexes, odd rows shifted right) so it fits printed maps whose hexes are not
// perfectly regular. Everything is stored on the Scene: flags[MOD].hexmap = { grid, hexes: { "c_r": { g, t, n } } }.
//   g = region: "b" Border, "w" Wild, "d" Dark · t = terrain: "r" road, "o" open, "h" hard, "x" impassable · n = place name
import { MOD, DialogV2, esc, community, currentLog, jflag, journeyHooks } from "./lib.mjs";
import { journeyStart } from "./journey-tools.mjs";

export const REGION = { b: { label: "Border Land", key: "border", color: 0x2f9e44 }, w: { label: "Wild Land", key: "wild", color: 0xe0b400 },
  d: { label: "Dark Land", key: "dark", color: 0xd9480f } };
export const TERRAIN = { r: { label: "Road", key: "road" }, o: { label: "Open", key: "open" }, h: { label: "Hard (hills, woods, marsh)", key: "hard" },
  x: { label: "Impassable", key: "impassable" } };
const key = (c, r) => `${c}_${r}`;
Hooks.once("init", () => {
  const reg = (k, def, name, hint) => game.settings.register(MOD, k, { scope: "world", config: true, type: String, default: def, name, hint, filePicker: "image" });
  reg("regionImage", "", "Hex map: image for region detection", "Map whose colours mark Border (green), Wild (yellow) and Dark (orange) lands. Empty = the scene background.");
  reg("snapshotImage", "", "Hex map: image for Journey Log pictures", "Map drawn under the route in the Journey Log picture (e.g. the players' map). Empty = the scene background.");
  game.settings.register(MOD, "hexOverlay", { scope: "client", config: false, type: Boolean, default: false });
});
const unkey = k => k.split("_").map(Number);

/* ---------- data ---------- */
// stored as an array (arrays are replaced whole on update, so removed hexes really go away; other flags stay untouched)
const cache = new WeakMap();
export function hexData(scene = canvas.scene) {
  const f = scene?.getFlag(MOD, "hexmap"); if (!f) return null;
  const cells = f.cells ?? [];
  if (!cache.has(cells)) cache.set(cells, Object.fromEntries(cells.map(({ k, ...h }) => [k, h])));
  return { grid: f.grid ?? null, hexes: cache.get(cells) };
}
export async function saveHexes(scene, hexes) {
  await scene.setFlag(MOD, "hexmap", { ...(scene.getFlag(MOD, "hexmap") ?? {}), cells: Object.entries(hexes).map(([k, h]) => ({ k, ...h })) });
}
export const gridOf = (scene = canvas.scene) => hexData(scene)?.grid ?? null;

/** centre of hex (c, r) in canvas coordinates */
export function centre(c, r, scene = canvas.scene, g = gridOf(scene)) {
  const d = scene.dimensions;
  return { x: d.sceneX + g.ox + c * g.w + ((r & 1) ? g.w / 2 : 0), y: d.sceneY + g.oy + r * g.rh };
}
/** hex under a canvas point (nearest centre) */
export function hexAt(x, y, scene = canvas.scene, g = gridOf(scene)) {
  if (!g) return null;
  const d = scene.dimensions, r0 = Math.round((y - d.sceneY - g.oy) / g.rh);
  let best = null;
  for (let r = r0 - 1; r <= r0 + 1; r++) {
    const c0 = Math.round((x - d.sceneX - g.ox - ((r & 1) ? g.w / 2 : 0)) / g.w);
    for (let c = c0 - 1; c <= c0 + 1; c++) {
      const p = centre(c, r, scene, g), dist = (p.x - x) ** 2 + (p.y - y) ** 2;
      if (!best || dist < best.dist) best = { c, r, dist };
    }
  }
  return best && { c: best.c, r: best.r };
}
export function neighbours(c, r) {
  const odd = r & 1;
  return [[c - 1, r], [c + 1, r], [c - 1 + odd, r - 1], [c + odd, r - 1], [c - 1 + odd, r + 1], [c + odd, r + 1]];
}
function polygon(c, r, scene, g) {
  const p = centre(c, r, scene, g), hw = g.w / 2, hh = g.rh * 2 / 3;
  return [p.x, p.y - hh, p.x + hw, p.y - hh / 2, p.x + hw, p.y + hh / 2, p.x, p.y + hh, p.x - hw, p.y + hh / 2, p.x - hw, p.y - hh / 2];
}
function bounds(scene, g) {
  const d = scene.dimensions;
  return { cols: Math.ceil(d.sceneWidth / g.w) + 1, rows: Math.ceil(d.sceneHeight / g.rh) + 1 };
}
export function info(c, r, scene = canvas.scene) {
  const h = hexData(scene)?.hexes?.[key(c, r)] ?? {};
  return { c, r, region: REGION[h.g]?.key ?? null, terrain: TERRAIN[h.t]?.key ?? "open", name: h.n ?? "", raw: h };
}

/* pending edits are batched into one scene update */
let pending = null, timer = null;
function edit(scene, k, patch) {
  pending ??= { scene, hexes: foundry.utils.deepClone(hexData(scene)?.hexes ?? {}) };
  const cur = { ...(pending.hexes[k] ?? {}), ...patch };
  for (const f of Object.keys(cur)) if (cur[f] === null || cur[f] === "") delete cur[f];
  if (Object.keys(cur).length) pending.hexes[k] = cur; else delete pending.hexes[k];
  clearTimeout(timer); timer = setTimeout(flush, 400);
  scheduleDraw(pending.hexes);
}
export async function flush() {
  clearTimeout(timer);
  if (!pending) return;
  const { scene, hexes } = pending; pending = null;
  await saveHexes(scene, hexes);
}

/* ---------- overlay ---------- */
let layer = null, routePreview = null, gridGfx = null, gridSig = "", drawTimer = null;
function scheduleDraw(hexes) { clearTimeout(drawTimer); drawTimer = setTimeout(() => { try { draw(hexes); } catch (e) { console.error(MOD, e); } }, 60); }
export const overlayState = { shown: false };
function ensureLayer() {
  if (layer && !layer.destroyed && layer.parent) return layer;
  layer = new PIXI.Container(); layer.eventMode = "none"; layer.zIndex = 1000;
  canvas.interface.addChild(layer);
  return layer;
}
export function draw(hexes = null) {
  if (!canvas?.ready || !game.user.isGM) return;
  const scene = canvas.scene, data = hexData(scene), g = data?.grid;
  const L = ensureLayer();
  L.removeChildren().forEach(c => { if (c !== gridGfx) c.destroy(); });
  L.visible = overlayState.shown;
  if (!g || !overlayState.shown) return;
  // the thin grid outline is drawn once per grid/scene and reused
  const sig = `${scene.id}:${g.w}:${g.rh}:${g.ox}:${g.oy}`;
  if (!gridGfx || gridGfx.destroyed || gridSig !== sig) {
    gridGfx?.destroy(); gridGfx = new PIXI.Graphics(); gridSig = sig;
    gridGfx.lineStyle(1, 0x000000, 0.35);
    const { cols, rows } = bounds(scene, g);
    for (let r = 0; r < rows; r++) for (let c = -1; c < cols; c++) gridGfx.drawPolygon(polygon(c, r, scene, g));
  }
  L.addChild(gridGfx);
  hexes ??= data.hexes ?? {};
  const gfx = new PIXI.Graphics();
  for (const [k, h] of Object.entries(hexes)) {
    const [c, r] = unkey(k), poly = polygon(c, r, scene, g);
    if (h.g) { gfx.beginFill(REGION[h.g].color, 0.28); gfx.drawPolygon(poly); gfx.endFill(); }
    if (h.t === "h") { const p = centre(c, r, scene, g); gfx.lineStyle(4, 0x5c3d1e, 0.8); gfx.drawPolygon(poly.map((v, i) => (i % 2 ? p.y : p.x) + (v - (i % 2 ? p.y : p.x)) * 0.72)); gfx.lineStyle(0); }
    if (h.t === "x") { gfx.beginFill(0x222222, 0.45); gfx.drawPolygon(poly); gfx.endFill(); }
    if (h.t === "r") { const p = centre(c, r, scene, g); gfx.beginFill(0x8b5a2b, 0.9); gfx.drawCircle(p.x, p.y, g.w * 0.09); gfx.endFill(); }
  }
  L.addChild(gfx);
  for (const [k, h] of Object.entries(hexes)) if (h.n) {
    const [c, r] = unkey(k), p = centre(c, r, scene, g);
    const t = new PIXI.Text(h.n, { fontSize: 18, fill: 0x000000, stroke: 0xffffff, strokeThickness: 4 });
    t.anchor.set(0.5, 1.6); t.position.set(p.x, p.y); L.addChild(t);
  }
  drawRoute(L, scene, g);
}
function drawRoute(L, scene, g) {
  const log = currentLog(), j = jflag(log);
  const path = routePreview ?? (j?.sceneId === scene.id ? j.path : null);
  if (!path?.length) return;
  const gfx = new PIXI.Graphics();
  gfx.lineStyle(8, routePreview ? 0x1c7ed6 : 0xc92a2a, 0.85);
  path.forEach((k, i) => { const [c, r] = unkey(k), p = centre(c, r, scene, g); i ? gfx.lineTo(p.x, p.y) : gfx.moveTo(p.x, p.y); });
  const step = routePreview ? 0 : (j?.step ?? 0);
  const [sc, sr] = unkey(path[Math.min(step, path.length - 1)]), sp = centre(sc, sr, scene, g);
  gfx.lineStyle(0); gfx.beginFill(0xffffff, 0.9); gfx.drawCircle(sp.x, sp.y, g.w * 0.18); gfx.endFill();
  L.addChild(gfx);
}

/* ---------- routes ---------- */
const cost = h => h?.t === "x" ? Infinity : h?.t === "h" ? 2 : h?.t === "r" ? 0.9 : 1;
/** cheapest path (list of keys, start first): a hard hex costs an extra day, roads are preferred */
export function route(from, to, scene = canvas.scene) {
  const hexes = hexData(scene)?.hexes ?? {}, g = gridOf(scene), { cols, rows } = bounds(scene, g);
  const start = key(from.c, from.r), goal = key(to.c, to.r);
  const dist = new Map([[start, 0]]), prev = new Map(), open = [[0, start]], done = new Set();
  while (open.length) {
    open.sort((a, b) => a[0] - b[0]);
    const [d, k] = open.shift();
    if (done.has(k)) continue; done.add(k);
    if (k === goal) break;
    const [c, r] = unkey(k);
    for (const [nc, nr] of neighbours(c, r)) {
      if (nc < -1 || nr < 0 || nc > cols || nr > rows) continue;
      const nk = key(nc, nr), w = cost(hexes[nk]);
      if (!isFinite(w) && nk !== goal) continue;
      const nd = d + (isFinite(w) ? w : 1);
      if (nd < (dist.get(nk) ?? Infinity)) { dist.set(nk, nd); prev.set(nk, k); open.push([nd, nk]); }
    }
  }
  if (!dist.has(goal)) return null;
  const path = [goal];
  while (path[0] !== start) path.unshift(prev.get(path[0]));
  return path;
}
export function routeStats(path, scene = canvas.scene) {
  const hexes = hexData(scene)?.hexes ?? {};
  const steps = path.slice(1);
  return { hexes: steps.length, hard: steps.filter(k => hexes[k]?.t === "h").length };
}
function companyToken(scene = canvas.scene) {
  const c = community();
  return scene.tokens.find(t => t.actorId === c?.id) ?? null;
}
async function moveCompany(scene, k) {
  const t = companyToken(scene); if (!t) return false;
  const [c, r] = unkey(k), p = centre(c, r, scene);
  const gs = scene.grid.size;
  await t.update({ x: p.x - (t.width * gs) / 2, y: p.y - (t.height * gs) / 2 });
  return true;
}

/* marching test → move the Company along the planned route */
journeyHooks.marched.push(async (log, hexes, left) => {
  const j = jflag(log); if (!j?.path?.length) return "";
  const scene = game.scenes.get(j.sceneId); if (!scene) return "";
  const step = Math.min(j.path.length - 1, (j.path.length - 1) - left);
  await log.setFlag(MOD, "journey", { ...j, left, step });
  const moved = await moveCompany(scene, j.path[step]);
  if (canvas.scene?.id === scene.id) draw();
  const here = info(...unkey(j.path[step]), scene);
  return `${moved ? "The Company token has moved there" : "Move the Company token there"}${here.region ? ` (${REGION[here.raw.g].label}${here.terrain !== "open" ? `, ${here.terrain}` : ""})` : ""};`;
});
/* journey event → region and terrain of the hex the Company stands on */
journeyHooks.currentHex = () => {
  const log = currentLog(), j = jflag(log);
  if (!j?.path?.length) return null;
  const scene = game.scenes.get(j.sceneId); if (!scene || !gridOf(scene)) return null;
  const i = info(...unkey(j.path[Math.min(j.step ?? 0, j.path.length - 1)]), scene);
  if (!i.region) return null;
  return { region: i.region, terrain: i.terrain === "impassable" ? "hard" : i.terrain, name: i.name };
};

/* ---------- Journey Log picture: the map with the route ---------- */
export async function snapshot(log) {
  const j = jflag(log); if (!j?.path?.length) return null;
  const scene = game.scenes.get(j.sceneId), g = gridOf(scene); if (!scene || !g) return null;
  const src = game.settings.get(MOD, "snapshotImage") || scene.background?.src; if (!src) return null;
  const img = await new Promise((res, rej) => { const i = new Image(); i.crossOrigin = "anonymous"; i.onload = () => res(i); i.onerror = rej; i.src = src; });
  const d = scene.dimensions, sx = img.naturalWidth / d.sceneWidth, sy = img.naturalHeight / d.sceneHeight;
  const pts = j.path.map(k => { const p = centre(...unkey(k), scene, g); return { x: (p.x - d.sceneX) * sx, y: (p.y - d.sceneY) * sy }; });
  const m = 4 * g.w * sx;
  const x0 = Math.max(0, Math.min(...pts.map(p => p.x)) - m), y0 = Math.max(0, Math.min(...pts.map(p => p.y)) - m);
  const x1 = Math.min(img.naturalWidth, Math.max(...pts.map(p => p.x)) + m), y1 = Math.min(img.naturalHeight, Math.max(...pts.map(p => p.y)) + m);
  const k = Math.min(1, 1400 / (x1 - x0));
  const cv = document.createElement("canvas"); cv.width = Math.round((x1 - x0) * k); cv.height = Math.round((y1 - y0) * k);
  const ctx = cv.getContext("2d");
  ctx.drawImage(img, x0, y0, x1 - x0, y1 - y0, 0, 0, cv.width, cv.height);
  ctx.lineWidth = Math.max(4, 10 * k); ctx.strokeStyle = "rgba(201,42,42,.9)"; ctx.lineJoin = "round";
  ctx.beginPath(); pts.forEach((p, i) => { const X = (p.x - x0) * k, Y = (p.y - y0) * k; i ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); }); ctx.stroke();
  for (const [p, col] of [[pts[0], "#2f9e44"], [pts.at(-1), "#c92a2a"]]) { ctx.fillStyle = col; ctx.beginPath(); ctx.arc((p.x - x0) * k, (p.y - y0) * k, Math.max(8, 18 * k), 0, 7); ctx.fill(); }
  const blob = await new Promise(r => cv.toBlob(r, "image/webp", 0.85));
  const dir = `worlds/${game.world.id}/journeys`, FP = foundry.applications.apps.FilePicker.implementation;
  try { await FP.createDirectory("data", dir); } catch {}
  const file = new File([blob], `${log.id}.webp`, { type: "image/webp" });
  const res = await FP.upload("data", dir, file, {}, { notify: false });
  const path = `${res?.path ?? `${dir}/${log.id}.webp`}?v=${Date.now()}`;
  await log.update({ img: path });
  return path;
}
Hooks.on(`${MOD}.journeyStarted`, log => { snapshot(log).catch(e => console.warn(MOD, "snapshot", e)); });
Hooks.on(`${MOD}.journeyEnded`, log => { snapshot(log).catch(e => console.warn(MOD, "snapshot", e)); });

/* ---------- auto-detect regions from the map colours ---------- */
export async function detectRegions(scene = canvas.scene, src = null, { overwrite = false } = {}) {
  const g = gridOf(scene); if (!g) throw new Error("Set the hex grid first.");
  src ||= game.settings.get(MOD, "regionImage") || scene.background?.src;
  const img = await new Promise((res, rej) => { const i = new Image(); i.crossOrigin = "anonymous"; i.onload = () => res(i); i.onerror = rej; i.src = src; });
  const S = 0.5, cv = document.createElement("canvas"); cv.width = Math.round(img.naturalWidth * S); cv.height = Math.round(img.naturalHeight * S);
  const ctx = cv.getContext("2d", { willReadFrequently: true }); ctx.drawImage(img, 0, 0, cv.width, cv.height);
  const px = ctx.getImageData(0, 0, cv.width, cv.height).data;
  const d = scene.dimensions, kx = cv.width / d.sceneWidth, ky = cv.height / d.sceneHeight;
  const hexes = foundry.utils.deepClone(hexData(scene)?.hexes ?? {}), { cols, rows } = bounds(scene, g);
  const count = { b: 0, w: 0, d: 0 };
  for (let r = 0; r < rows; r++) for (let c = -1; c < cols; c++) {
    const k = key(c, r); if (!overwrite && hexes[k]?.g) continue;
    const p = centre(c, r, scene, g), votes = { b: 0, w: 0, d: 0, n: 0 }, mean = [0, 0, 0, 0];
    for (const [dx, dy] of [[0, 0], [-.25, -.2], [.25, -.2], [-.25, .2], [.25, .2], [0, -.35], [0, .35], [-.3, 0], [.3, 0]]) {
      const X = Math.round((p.x - d.sceneX + dx * g.w) * kx), Y = Math.round((p.y - d.sceneY + dy * g.rh) * ky);
      if (X < 0 || Y < 0 || X >= cv.width || Y >= cv.height) continue;
      const i = (Y * cv.width + X) * 4; votes[classify(px[i], px[i + 1], px[i + 2])]++;
      mean[0] += px[i]; mean[1] += px[i + 1]; mean[2] += px[i + 2]; mean[3]++;
    }
    const top = ["b", "w", "d"].sort((a, b) => votes[b] - votes[a])[0];
    // only hexes that are drawn on the map: most of their 6 edges show a dark line (skips frames, legends, sea)
    const lum = (X, Y) => { const i = (Y * cv.width + X) * 4; return 0.3 * px[i] + 0.59 * px[i + 1] + 0.11 * px[i + 2]; };
    let edges = 0;
    for (const [ex, ey] of [[.5, 0], [-.5, 0], [.25, -.5], [-.25, -.5], [.25, .5], [-.25, .5]]) {
      const X = Math.round((p.x - d.sceneX + ex * g.w) * kx), Y = Math.round((p.y - d.sceneY + ey * g.rh) * ky);
      let m = 255;
      for (let yy = Y - 3; yy <= Y + 3; yy++) for (let xx = X - 3; xx <= X + 3; xx++) if (xx >= 0 && yy >= 0 && xx < cv.width && yy < cv.height) m = Math.min(m, lum(xx, yy));
      if (m < 95) edges++;
    }
    if (votes[top] >= 4 && edges >= 4) {
      hexes[k] = { ...(hexes[k] ?? {}), g: top }; count[top]++;
      // dull dark brown fill = the map's impassable terrain (mountain chains)
      const [R, G, B] = mean.slice(0, 3).map(v => v / mean[3]), mx = Math.max(R, G, B), mn = Math.min(R, G, B), l = (mx + mn) / 2, sat = (mx - mn) / (l < 128 ? mx + mn : 510 - mx - mn);
      if (top === "d" && l < 95 && sat < 0.42 && (overwrite || !hexes[k].t)) { hexes[k].t = "x"; count.x = (count.x ?? 0) + 1; }
    }
  }
  await saveHexes(scene, hexes);
  return count;
}
/** green → Border, yellow → Wild, orange/red → Dark; dark ink, paper, water → nothing */
export function classify(R, G, B) {
  const max = Math.max(R, G, B), min = Math.min(R, G, B), l = (max + min) / 2, s = max === min ? 0 : (max - min) / (l < 128 ? max + min : 510 - max - min);
  if (l < 60 || s < 0.22) return "n";
  let h = max === R ? ((G - B) / (max - min)) * 60 : max === G ? (2 + (B - R) / (max - min)) * 60 : (4 + (R - G) / (max - min)) * 60;
  if (h < 0) h += 360;
  if (h >= 65 && h < 170) return "b";
  if (h >= 42 && h < 65) return "w";
  if (h < 42 || h >= 330) return "d";
  return "n";
}

/* ---------- the painter panel ---------- */
const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
export class HexPainter extends ApplicationV2 {
  static DEFAULT_OPTIONS = { id: "tor2e-hexmap", window: { title: "Hex map", icon: "fa-solid fa-map-location-dot", resizable: false },
    position: { width: 330, top: 80, left: 120 }, classes: ["tor2e-toolkit", "hex-painter"] };
  brush = { g: "w", t: null, n: null, mode: "paint" };
  async _renderHTML() {
    const g = gridOf() ?? { w: 87.58, rh: 76.3, ox: 11.8, oy: 14 };
    const b = this.brush, btn = (field, v, label, extra = "") => `<button type="button" data-f="${field}" data-v="${v}" class="${b[field] === v ? "active" : ""}" ${extra}>${label}</button>`;
    const div = document.createElement("div");
    div.innerHTML = `
      <p class="hint">Click or drag on the map. Scene: <b>${esc(canvas.scene?.name ?? "—")}</b></p>
      <fieldset><legend>Mode</legend>${btn("mode", "paint", "🖌 Paint")}${btn("mode", "route", "🧭 Route")}${btn("mode", "name", "🏷 Name")}</fieldset>
      <fieldset><legend>Region</legend>${btn("g", "b", "Border")}${btn("g", "w", "Wild")}${btn("g", "d", "Dark")}${btn("g", "", "clear")}${btn("g", null, "keep")}</fieldset>
      <fieldset><legend>Terrain</legend>${btn("t", "r", "Road")}${btn("t", "o", "Open")}${btn("t", "h", "Hard")}${btn("t", "x", "Impassable")}${btn("t", null, "keep")}</fieldset>
      <fieldset><legend>Grid (scene pixels)</legend>
        <div class="row"><label>Hex width <input name="w" type="number" step="0.01" value="${g.w}"></label><label>Row step <input name="rh" type="number" step="0.01" value="${g.rh}"></label></div>
        <div class="row"><label>Offset X <input name="ox" type="number" step="0.1" value="${g.ox}"></label><label>Offset Y <input name="oy" type="number" step="0.1" value="${g.oy}"></label></div>
        <button type="button" data-a="grid">Save grid</button></fieldset>
      <fieldset><legend>Tools</legend>
        <button type="button" data-a="detect">🎨 Detect regions from map colours</button>
        <button type="button" data-a="clear">🗑 Clear all hex data</button></fieldset>
      <p class="hint">${Object.keys(hexData()?.hexes ?? {}).length} hexes painted. Route mode: click the destination — the path starts at the Company token.</p>`;
    return div;
  }
  _replaceHTML(result, content) { content.replaceChildren(result); }
  _onRender() {
    const el = this.element;
    el.querySelectorAll("[data-f]").forEach(b => b.addEventListener("click", () => {
      const v = b.dataset.v === "null" ? null : b.dataset.v; this.brush[b.dataset.f] = v; this.render();
    }));
    el.querySelector("[data-a=grid]").addEventListener("click", async () => {
      const v = n => Number(el.querySelector(`[name=${n}]`).value);
      await canvas.scene.update({ [`flags.${MOD}.hexmap.grid`]: { w: v("w"), rh: v("rh"), ox: v("ox"), oy: v("oy") } });
      overlayState.shown = true; draw(); this.render();
    });
    el.querySelector("[data-a=detect]").addEventListener("click", async () => {
      try { const n = await detectRegions(); ui.notifications.info(`Regions found: Border ${n.b}, Wild ${n.w}, Dark ${n.d}. Check them and paint over mistakes.`); draw(); this.render(); }
      catch (e) { ui.notifications.error(e.message); }
    });
    el.querySelector("[data-a=clear]").addEventListener("click", async () => {
      if (!await DialogV2.confirm({ window: { title: "Clear hex data" }, content: "<p>Remove every painted hex on this scene?</p>" })) return;
      await saveHexes(canvas.scene, {}); draw(); this.render();
    });
  }
  async _onClose(o) { await flush(); stopPainting(); routePreview = null; draw(); return super._onClose?.(o); }
}

/* canvas input while the painter is open (DOM listener: independent of the active layer) */
let painter = null, down = false, lastKey = null, listeners = null;
function canvasPoint(ev) { return canvas.canvasCoordinatesFromClient({ x: ev.clientX, y: ev.clientY }); }
async function onDown(ev) {
  if (ev.button !== 0 || !painter?.rendered || !gridOf()) return;
  const p = canvasPoint(ev), h = hexAt(p.x, p.y); if (!h) return;
  const b = painter.brush;
  if (b.mode === "route") { ev.stopPropagation(); return planRoute(h); }
  if (b.mode === "name") {
    ev.stopPropagation();
    const cur = info(h.c, h.r).name;
    const n = await DialogV2.prompt({ window: { title: "Place name" }, content: `<input name="n" value="${esc(cur)}" autofocus>`, ok: { callback: (e, bt) => bt.form.elements.n.value }, rejectClose: false });
    if (n !== null && n !== undefined) edit(canvas.scene, key(h.c, h.r), { n: n.trim() || null });
    return;
  }
  ev.stopPropagation(); down = true; paint(h);
}
function onMove(ev) {
  if (!down || !painter?.rendered) return;
  const p = canvasPoint(ev), h = hexAt(p.x, p.y); if (h) paint(h);
}
function onUp() { down = false; lastKey = null; }
function paint(h) {
  const k = key(h.c, h.r); if (k === lastKey) return; lastKey = k;
  const b = painter.brush, patch = {};
  if (b.g !== null) patch.g = b.g || null;
  if (b.t !== null) patch.t = b.t === "o" ? null : b.t;
  if (Object.keys(patch).length) edit(canvas.scene, k, patch);
}
function startPainting() {
  if (listeners) return;
  const board = document.getElementById("board");
  listeners = { board, down: e => onDown(e), move: e => onMove(e), up: () => onUp() };
  board.addEventListener("pointerdown", listeners.down, true);
  board.addEventListener("pointermove", listeners.move, true);
  window.addEventListener("pointerup", listeners.up, true);
}
function stopPainting() {
  if (!listeners) return;
  listeners.board.removeEventListener("pointerdown", listeners.down, true);
  listeners.board.removeEventListener("pointermove", listeners.move, true);
  window.removeEventListener("pointerup", listeners.up, true);
  listeners = null;
}
export function openPainter() {
  if (!game.user.isGM) return;
  painter ??= new HexPainter();
  overlayState.shown = true; draw();
  painter.render({ force: true }); startPainting();
  return painter;
}

/** route from the Company token to hex h → preview → Journey start with the counted hexes */
export async function planRoute(h, scene = canvas.scene) {
  const t = companyToken(scene);
  if (!t) return ui.notifications.warn("Put the Company token on this map first — the route starts there.");
  const from = hexAt(t.x + (t.width * scene.grid.size) / 2, t.y + (t.height * scene.grid.size) / 2, scene);
  const path = route(from, h, scene);
  if (!path) return ui.notifications.warn("No way through (impassable hexes).");
  routePreview = path; draw();
  const st = routeStats(path, scene), fromName = info(from.c, from.r, scene).name, toName = info(h.c, h.r, scene).name;
  if (currentLog()) { ui.notifications.warn("A journey is already in progress — end it first."); routePreview = null; draw(); return null; }
  const log = await journeyStart({ from: fromName || undefined, to: toName || "", hexes: st.hexes, hard: st.hard, path, sceneId: scene.id });
  routePreview = null; draw();
  return log;
}

/* keep the overlay in sync */
Hooks.on("canvasReady", () => { layer = null; gridGfx = null; if (overlayState.shown) draw(); });
Hooks.on("updateScene", (scene, changes) => { if (scene.id === canvas.scene?.id && foundry.utils.hasProperty(changes, `flags.${MOD}`)) draw(); });
Hooks.on("updateItem", item => { if (item.type === "journey-log" && overlayState.shown) draw(); });
