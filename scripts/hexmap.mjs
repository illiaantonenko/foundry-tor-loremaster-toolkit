// Hex map: region/terrain data painted over a journey map, routes and journey automation (Core p.108-116).
// Geometry is our own (pointy-top hexes, odd rows shifted right) so it fits printed maps whose hexes are not
// perfectly regular. Everything is stored on the Scene: flags[MOD].hexmap = { grid, hexes: { "c_r": { g, t, n } } }.
//   g = region: "b" Border, "w" Wild, "d" Dark · t = terrain: "r" road, "b" bridge (= road), "o" open, "h" hard, "x" impassable · n = place name
import { MOD, DialogV2, esc, community, currentLog, jflag, journeyHooks } from "./lib.mjs";
import { journeyStart } from "./journey-tools.mjs";

export const REGION = { b: { label: "Border Land", key: "border", color: 0x2f9e44 }, w: { label: "Wild Land", key: "wild", color: 0xe0b400 },
  d: { label: "Dark Land", key: "dark", color: 0xd9480f } };
// b = bridge: a road crossing a river — counts as road everywhere (never hard), drawn with a bridge mark
export const TERRAIN = { r: { label: "Road", key: "road" }, b: { label: "Bridge", key: "road" }, o: { label: "Open", key: "open" }, h: { label: "Hard (hills, woods, marsh)", key: "hard" },
  x: { label: "Impassable", key: "impassable" } };
const isRoad = h => h?.t === "r" || h?.t === "b";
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
let layer = null, routePreview = null, gridGfx = null, gridSig = "", drawTimer = null, hardPreview = [];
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
  }
  // roads: a continuous line between neighbouring road/bridge hexes (a lone road hex gets a dot)
  const road = new PIXI.Graphics(), bridges = [];
  for (const [k, h] of Object.entries(hexes)) {
    if (!isRoad(h)) continue;
    const [c, r] = unkey(k), p = centre(c, r, scene, g);
    let linked = false;
    for (const [nc, nr] of neighbours(c, r)) {
      const nh = hexes[key(nc, nr)]; if (!isRoad(nh)) continue;
      if (h.rd && nh.rd) { linked = true; continue; }   // both from a drawn road: the drawn line shows it
      linked = true;
      if (key(nc, nr) < k) continue;   // each pair once
      const q = centre(nc, nr, scene, g);
      road.lineStyle(g.w * 0.16, 0xf2e6c8, 0.9); road.moveTo(p.x, p.y); road.lineTo(q.x, q.y);   // pale edge
      road.lineStyle(g.w * 0.09, 0x6b3e17, 1); road.moveTo(p.x, p.y); road.lineTo(q.x, q.y);    // road
    }
    if (!linked && !h.rd) { road.lineStyle(2, 0xf2e6c8, 0.9); road.beginFill(0x6b3e17, 1); road.drawCircle(p.x, p.y, g.w * 0.11); road.endFill(); road.lineStyle(0); }
    if (h.t === "b" && !h.rd) bridges.push(p);
  }
  for (const p of bridges) {   // bridge: a stone arch over the road line
    const R = g.w * 0.2;
    road.lineStyle(0); road.beginFill(0xf2e6c8, 1); road.drawRoundedRect(p.x - R, p.y - R * 0.55, R * 2, R * 1.1, R * 0.3); road.endFill();
    road.lineStyle(3, 0x3b2410, 1); road.drawRoundedRect(p.x - R, p.y - R * 0.55, R * 2, R * 1.1, R * 0.3);
    road.moveTo(p.x - R * 0.7, p.y + R * 0.35); road.bezierCurveTo(p.x - R * 0.4, p.y - R * 0.4, p.x + R * 0.4, p.y - R * 0.4, p.x + R * 0.7, p.y + R * 0.35);
    road.lineStyle(0);
  }
  for (const k of hardPreview) {   // candidates from "Find hard terrain", not yet applied
    const [c, r] = unkey(k), p = centre(c, r, scene, g), poly = polygon(c, r, scene, g);
    gfx.lineStyle(5, 0xff8c00, 0.95); gfx.drawPolygon(poly.map((v, i) => (i % 2 ? p.y : p.x) + (v - (i % 2 ? p.y : p.x)) * 0.85)); gfx.lineStyle(0);
  }
  L.addChild(gfx); L.addChild(road);
  L.addChild(drawRoads(g));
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
const cost = h => h?.t === "x" ? Infinity : h?.t === "h" ? 2 : isRoad(h) ? 0.9 : 1;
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
  const step = Math.min(j.path.length - 1, (j.path.length - 1) - left), from = j.step ?? 0;
  await log.setFlag(MOD, "journey", { ...j, left, step });
  // walk hex by hex (players see the Company travel) and leave a trail behind
  let moved = false;
  for (let i = from + 1; i <= step; i++) { moved = await moveCompany(scene, j.path[i]); if (from + 1 < step) await new Promise(r => setTimeout(r, 450)); }
  if (step <= from) moved = await moveCompany(scene, j.path[step]);
  try { await updateTrail(scene, log, j.path.slice(0, step + 1)); } catch (e) { console.warn(MOD, "trail", e); }
  if (canvas.scene?.id === scene.id) draw();
  const here = info(...unkey(j.path[step]), scene);
  return `${moved ? "The Company token has moved there" : "Move the Company token there"}${here.region ? ` (${REGION[here.raw.g].label}${here.terrain !== "open" ? `, ${here.terrain}` : ""})` : ""};`;
});
/** the travelled part of the route as a dashed line players can see (one Drawing per journey) */
export async function updateTrail(scene, log, keys) {
  if (keys.length < 2) return;
  const pts = keys.map(k => centre(...unkey(k), scene));
  const x0 = Math.min(...pts.map(p => p.x)), y0 = Math.min(...pts.map(p => p.y));
  const points = pts.flatMap(p => [Math.round(p.x - x0), Math.round(p.y - y0)]);
  const data = { x: x0, y: y0, shape: { type: "p", points, width: Math.max(...points.filter((_, i) => !(i % 2))) + 1, height: Math.max(...points.filter((_, i) => i % 2)) + 1 },
    strokeColor: "#7a1f12", strokeWidth: 10, strokeAlpha: 0.85, fillType: 0, bezierFactor: 0.4, hidden: false, locked: true,
    flags: { [MOD]: { trail: log.id } } };
  const old = scene.drawings.find(d => d.getFlag(MOD, "trail") === log.id);
  if (old) await old.update(data); else await scene.createEmbeddedDocuments("Drawing", [data]);
}
/* a new journey clears older trails */
Hooks.on(`${MOD}.journeyStarted`, async log => {
  const j = jflag(log), scene = game.scenes.get(j?.sceneId); if (!scene || !game.user.isGM) return;
  const old = scene.drawings.filter(d => d.getFlag(MOD, "trail") && d.getFlag(MOD, "trail") !== log.id).map(d => d.id);
  if (old.length) await scene.deleteEmbeddedDocuments("Drawing", old);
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

/* ---------- hard terrain candidates from the drawing ---------- */
// Woods, hills and marshes are dense pen strokes; open land is sparse horizontal hatching. Measure, per hex, how many
// pixels have a strong left-right brightness change (vertical edges), on the players' map (no hex lines, no colours).
// Only land hexes with a region qualify; roads, bridges, impassable and named hexes are left alone.
export async function findHard(scene = canvas.scene, { sensitivity = 5, src = null } = {}) {
  const g = gridOf(scene); if (!g) throw new Error("Set the hex grid first.");
  src ||= game.settings.get(MOD, "snapshotImage") || scene.background?.src;
  const img = await new Promise((res, rej) => { const i = new Image(); i.crossOrigin = "anonymous"; i.onload = () => res(i); i.onerror = rej; i.src = src; });
  const S = 0.25, cv = document.createElement("canvas"); cv.width = Math.round(img.naturalWidth * S); cv.height = Math.round(img.naturalHeight * S);
  const ctx = cv.getContext("2d", { willReadFrequently: true }); ctx.drawImage(img, 0, 0, cv.width, cv.height);
  const px = ctx.getImageData(0, 0, cv.width, cv.height).data, W = cv.width;
  const lum = (X, Y) => { const i = (Y * W + X) * 4; return 0.3 * px[i] + 0.59 * px[i + 1] + 0.11 * px[i + 2]; };
  const d = scene.dimensions, kx = cv.width / d.sceneWidth, ky = cv.height / d.sceneHeight;
  const limit = 0.34 - sensitivity * 0.025;   // sensitivity 5 → 0.215 of the pixels
  const hexes = hexData(scene)?.hexes ?? {}, out = [];
  for (const [k, h] of Object.entries(hexes)) {
    if (!h.g || h.t || h.n) continue;
    const [c, r] = unkey(k), p = centre(c, r, scene, g);
    const cx = (p.x - d.sceneX) * kx, cy = (p.y - d.sceneY) * ky, rx = g.w * 0.38 * kx, ry = g.rh * 0.38 * ky;
    let n = 0, e = 0;
    for (let Y = Math.round(cy - ry); Y <= cy + ry; Y++) for (let X = Math.round(cx - rx); X <= cx + rx; X++) {
      if (X < 1 || Y < 0 || X >= W - 1 || Y >= cv.height) continue;
      n++; if (Math.abs(lum(X + 1, Y) - lum(X - 1, Y)) > 35) e++;
    }
    if (n > 50 && e / n >= limit) out.push(k);
  }
  return out;
}

/* ---------- drawn roads: smooth lines over the printed roads; the hexes they cross become road hexes ---------- */
// stored with the hex data: flags[MOD].hexmap.roads = [{ id, name, pts: [[x, y]…] }], .bridges = [[x, y]…] (scene pixels)
export const roadDraft = { id: null, name: "", pts: [] };
let dragIdx = -1;
export const roadData = (scene = canvas.scene) => { const f = scene?.getFlag(MOD, "hexmap") ?? {}; return { roads: f.roads ?? [], bridges: f.bridges ?? [] }; };
function nearPoint(pts, p, r) { let best = -1, bd = r * r; pts.forEach(([x, y], i) => { const d = (x - p.x) ** 2 + (y - p.y) ** 2; if (d <= bd) { bd = d; best = i; } }); return best; }
/** Catmull-Rom curve through the points (smooth, passes through every point) */
function smooth(gfx, pts) {
  if (pts.length < 2) return;
  gfx.moveTo(...pts[0]);
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    gfx.bezierCurveTo(p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6, p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6, p2[0], p2[1]);
  }
}
/** points along the curve, every ~step px (for the hexes a road crosses and for bridges) */
function sample(pts, step) {
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(pts.length - 1, i + 2)];
    const c1 = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6], c2 = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    const n = Math.max(2, Math.ceil(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) / step));
    for (let k = 0; k <= n; k++) { const t = k / n, u = 1 - t;
      out.push([u * u * u * p1[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p2[0], u * u * u * p1[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p2[1]]); }
  }
  return out;
}
function drawRoads(g) {
  const gfx = new PIXI.Graphics(), { roads, bridges } = roadData();
  const line = (pts, draft) => {
    gfx.lineStyle(g.w * 0.13, 0xf2e6c8, draft ? 0.6 : 0.85); smooth(gfx, pts);
    gfx.lineStyle(g.w * 0.065, draft ? 0x1c7ed6 : 0x6b3e17, 1); smooth(gfx, pts);
  };
  for (const r of roads) if (r.id !== roadDraft.id) line(r.pts, false);
  if (roadDraft.pts.length) {
    line(roadDraft.pts, true);
    gfx.lineStyle(2, 0xffffff, 1);
    for (const [x, y] of roadDraft.pts) { gfx.beginFill(0x1c7ed6, 1); gfx.drawCircle(x, y, g.w * 0.07); gfx.endFill(); }
  }
  for (const [x, y] of bridges) {   // stone arch
    const R = g.w * 0.2;
    gfx.lineStyle(0); gfx.beginFill(0xf2e6c8, 1); gfx.drawRoundedRect(x - R, y - R * 0.55, R * 2, R * 1.1, R * 0.3); gfx.endFill();
    gfx.lineStyle(3, 0x3b2410, 1); gfx.drawRoundedRect(x - R, y - R * 0.55, R * 2, R * 1.1, R * 0.3);
    gfx.moveTo(x - R * 0.7, y + R * 0.35); gfx.bezierCurveTo(x - R * 0.4, y - R * 0.4, x + R * 0.4, y - R * 0.4, x + R * 0.7, y + R * 0.35);
  }
  gfx.lineStyle(0);
  return gfx;
}
function roadBox() {
  const { roads } = roadData();
  const list = roads.map(r => `<div class="row" style="align-items:center"><span style="flex:2">${esc(r.name || "Road")} <span style="opacity:.6">(${r.pts.length} pts)</span></span>
    <button type="button" data-road-edit="${r.id}" style="flex:1">Edit</button><button type="button" data-road-del="${r.id}" style="flex:1">Delete</button></div>`).join("");
  return `<fieldset><legend>Road</legend>
    <p class="hint">Click points along the printed road (more points on bends); drag a point to move it.</p>
    <label style="width:100%">Name <input name="roadName" value="${esc(roadDraft.name)}" placeholder="e.g. Great East Road"></label>
    ${roadDraft.pts.length ? `<div class="row"><button type="button" data-a="road-done">✔ Finish road (${roadDraft.pts.length})</button><button type="button" data-a="road-undo">↶ Undo point</button><button type="button" data-a="road-cancel">✖ Cancel</button></div>` : ""}
    ${list ? `<div style="margin-top:6px">${list}</div>` : ""}</fieldset>`;
}
async function saveRoads(scene, roads, bridges) {
  await scene.setFlag(MOD, "hexmap", { ...(scene.getFlag(MOD, "hexmap") ?? {}), roads, bridges });
  await syncRoadHexes(scene);
}
/** road/bridge terrain for every hex a drawn road crosses (rd = from a drawn road); hexes no longer crossed lose it */
export async function syncRoadHexes(scene = canvas.scene) {
  const g = gridOf(scene), { roads, bridges } = roadData(scene), hx = foundry.utils.deepClone(hexData(scene)?.hexes ?? {});
  const on = new Set(), br = new Set();
  for (const r of roads) for (const [x, y] of sample(r.pts, g.w / 5)) { const h = hexAt(x, y, scene, g); on.add(key(h.c, h.r)); }
  for (const [x, y] of bridges) { const h = hexAt(x, y, scene, g); br.add(key(h.c, h.r)); }
  for (const [k, h] of Object.entries(hx)) if (h.rd && !on.has(k) && !br.has(k)) { delete h.rd; delete h.t; if (!Object.keys(h).length) delete hx[k]; }
  for (const k of new Set([...on, ...br])) {
    const h = hx[k] ?? {};
    if (h.t === "x") continue;   // an impassable hex stays impassable
    hx[k] = { ...h, t: br.has(k) ? "b" : "r", rd: 1 };
  }
  await saveHexes(scene, hx);
  return on.size;
}
export async function roadFinish(scene = canvas.scene) {
  if (roadDraft.pts.length < 2) return ui.notifications.warn("A road needs at least two points.");
  const { roads, bridges } = roadData(scene);
  const r = { id: roadDraft.id ?? foundry.utils.randomID(), name: roadDraft.name || `Road ${roads.length + 1}`, pts: roadDraft.pts };
  const next = roads.filter(x => x.id !== r.id).concat([r]);
  roadDraft.id = null; roadDraft.name = ""; roadDraft.pts = [];
  await saveRoads(scene, next, bridges); draw(); painter?.render();
  return r;
}
export function roadEdit(id, scene = canvas.scene) {
  const r = roadData(scene).roads.find(x => x.id === id); if (!r) return;
  roadDraft.id = r.id; roadDraft.name = r.name; roadDraft.pts = r.pts.map(p => [...p]);
  if (painter) { painter.brush.mode = "road"; painter.render(); }
  draw();
}
export async function roadDelete(id, scene = canvas.scene) {
  const { roads, bridges } = roadData(scene), r = roads.find(x => x.id === id);
  if (!r || !await DialogV2.confirm({ window: { title: "Delete road" }, content: `<p>Delete ${esc(r.name)}?</p>` })) return;
  await saveRoads(scene, roads.filter(x => x.id !== id), bridges); draw(); painter?.render();
}
export async function bridgeToggle(p, scene = canvas.scene) {
  const { roads, bridges } = roadData(scene), g = gridOf(scene);
  const i = nearPoint(bridges, p, g.w * 0.3);
  const next = i >= 0 ? bridges.filter((_, j) => j !== i) : bridges.concat([[Math.round(p.x), Math.round(p.y)]]);
  await saveRoads(scene, roads, next); draw(); painter?.render();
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
      <fieldset><legend>Mode</legend>${btn("mode", "paint", "🖌 Paint")}${btn("mode", "route", "🧭 Route")}${btn("mode", "name", "🏷 Name")}${btn("mode", "road", "🛣 Road")}${btn("mode", "bridge", "🌉 Bridge")}</fieldset>
      <fieldset><legend>Region</legend>${btn("g", "b", "Border")}${btn("g", "w", "Wild")}${btn("g", "d", "Dark")}${btn("g", "", "clear")}${btn("g", null, "keep")}</fieldset>
      <fieldset><legend>Terrain</legend>${btn("t", "r", "Road")}${btn("t", "b", "Bridge")}${btn("t", "o", "Open")}${btn("t", "h", "Hard")}${btn("t", "x", "Impassable")}${btn("t", null, "keep")}</fieldset>
      ${b.mode === "route" ? routeBox(this) : ""}${b.mode === "road" ? roadBox() : ""}${b.mode === "bridge" ? `<fieldset><legend>Bridges</legend><p class="hint">Click on a road where it crosses a river to place a bridge; click a bridge to remove it. ${(roadData().bridges ?? []).length} bridges.</p></fieldset>` : ""}
      <fieldset><legend>Grid (scene pixels)</legend>
        <div class="row"><label>Hex width <input name="w" type="number" step="0.01" value="${g.w}"></label><label>Row step <input name="rh" type="number" step="0.01" value="${g.rh}"></label></div>
        <div class="row"><label>Offset X <input name="ox" type="number" step="0.1" value="${g.ox}"></label><label>Offset Y <input name="oy" type="number" step="0.1" value="${g.oy}"></label></div>
        <button type="button" data-a="grid">Save grid</button></fieldset>
      <fieldset><legend>Tools</legend>
        <button type="button" data-a="detect">🎨 Detect regions from map colours</button>
        <div class="row" style="align-items:center"><button type="button" data-a="hard-find" style="flex:2">⛰ Find hard terrain</button>
          <label style="flex:1">sensitivity <input name="hardSens" type="number" min="1" max="9" step="1" value="${this.hardSens ?? 5}"></label></div>
        ${hardPreview.length ? `<div class="row"><button type="button" data-a="hard-apply">✔ Mark ${hardPreview.length} as Hard</button><button type="button" data-a="hard-cancel">✖ Discard</button></div>
          <p class="hint">Orange = candidates (dense drawing: woods, hills, marsh). Rivers and labels can show up too — check after applying and fix with Open.</p>` : ""}
        <button type="button" data-a="clear">🗑 Clear all hex data</button></fieldset>
      <p class="hint">${Object.keys(hexData()?.hexes ?? {}).length} hexes painted. Route mode: click points along the way (e.g. along a road) — the path starts at the Company token; nothing starts until you press Start journey.</p>`;
    return div;
  }
  _replaceHTML(result, content) { content.replaceChildren(result); }
  _onRender() {
    const el = this.element;
    el.querySelectorAll("[data-f]").forEach(b => b.addEventListener("click", () => {
      const v = b.dataset.v === "null" ? null : b.dataset.v; this.brush[b.dataset.f] = v; this.render();
    }));
    el.querySelector("[data-a=route-go]")?.addEventListener("click", () => routeConfirm());
    el.querySelector("[data-a=road-done]")?.addEventListener("click", () => roadFinish());
    el.querySelector("[data-a=road-undo]")?.addEventListener("click", () => { roadDraft.pts.pop(); draw(); this.render(); });
    el.querySelector("[data-a=road-cancel]")?.addEventListener("click", () => { roadDraft.pts = []; roadDraft.id = null; draw(); this.render(); });
    el.querySelector("[name=roadName]")?.addEventListener("change", e => { roadDraft.name = e.target.value; });
    el.querySelectorAll("[data-road-edit]").forEach(b => b.addEventListener("click", () => roadEdit(b.dataset.roadEdit)));
    el.querySelectorAll("[data-road-del]").forEach(b => b.addEventListener("click", () => roadDelete(b.dataset.roadDel)));
    el.querySelector("[data-a=route-undo]")?.addEventListener("click", () => { draft.points.pop(); routeRecompute(); });
    el.querySelector("[data-a=route-clear]")?.addEventListener("click", () => routeClear());
    el.querySelector("[data-a=grid]").addEventListener("click", async () => {
      const v = n => Number(el.querySelector(`[name=${n}]`).value);
      await canvas.scene.update({ [`flags.${MOD}.hexmap.grid`]: { w: v("w"), rh: v("rh"), ox: v("ox"), oy: v("oy") } });
      overlayState.shown = true; draw(); this.render();
    });
    el.querySelector("[data-a=hard-find]").addEventListener("click", async () => {
      this.hardSens = Number(el.querySelector("[name=hardSens]").value) || 5;
      try { hardPreview = await findHard(canvas.scene, { sensitivity: this.hardSens }); overlayState.shown = true; draw(); this.render();
        ui.notifications.info(`${hardPreview.length} candidate hexes for hard terrain.`); }
      catch (e) { ui.notifications.error(e.message); }
    });
    el.querySelector("[data-a=hard-apply]")?.addEventListener("click", async () => {
      const hx = foundry.utils.deepClone(hexData(canvas.scene).hexes);
      for (const k of hardPreview) hx[k] = { ...(hx[k] ?? {}), t: "h" };
      await saveHexes(canvas.scene, hx); hardPreview = []; draw(); this.render();
    });
    el.querySelector("[data-a=hard-cancel]")?.addEventListener("click", () => { hardPreview = []; draw(); this.render(); });
    el.querySelector("[data-a=detect]").addEventListener("click", async () => {
      try { const n = await detectRegions(); ui.notifications.info(`Regions found: Border ${n.b}, Wild ${n.w}, Dark ${n.d}. Check them and paint over mistakes.`); draw(); this.render(); }
      catch (e) { ui.notifications.error(e.message); }
    });
    el.querySelector("[data-a=clear]").addEventListener("click", async () => {
      if (!await DialogV2.confirm({ window: { title: "Clear hex data" }, content: "<p>Remove every painted hex on this scene?</p>" })) return;
      await saveHexes(canvas.scene, {}); draw(); this.render();
    });
  }
  async _onClose(o) { await flush(); stopPainting(); routeClear(false); return super._onClose?.(o); }
}

/* canvas input while the painter is open (DOM listener: independent of the active layer) */
let painter = null, down = false, lastKey = null, listeners = null;
function canvasPoint(ev) { return canvas.canvasCoordinatesFromClient({ x: ev.clientX, y: ev.clientY }); }
async function onDown(ev) {
  if (ev.button !== 0 || !painter?.rendered || !gridOf()) return;
  const p = canvasPoint(ev), h = hexAt(p.x, p.y); if (!h) return;
  const b = painter.brush;
  if (b.mode === "route") { ev.stopPropagation(); return routeAdd(h); }
  if (b.mode === "road") {
    ev.stopPropagation();
    const near = nearPoint(roadDraft.pts, p, 14 / canvas.stage.scale.x);
    if (near >= 0) { dragIdx = near; return; }
    roadDraft.pts.push([Math.round(p.x), Math.round(p.y)]); draw(); painter.render(); return;
  }
  if (b.mode === "bridge") { ev.stopPropagation(); return bridgeToggle(p); }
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
  if (dragIdx >= 0 && painter?.rendered) { const p = canvasPoint(ev); roadDraft.pts[dragIdx] = [Math.round(p.x), Math.round(p.y)]; scheduleDraw(); return; }
  if (!down || !painter?.rendered) return;
  const p = canvasPoint(ev), h = hexAt(p.x, p.y); if (h) paint(h);
}
function onUp() { down = false; lastKey = null; if (dragIdx >= 0) { dragIdx = -1; draw(); } }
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

/* ---------- planning a route: waypoints → preview → confirm ---------- */
export const draft = { points: [], path: null, scene: null };
function routeBox() {
  if (!draft.points.length) return `<fieldset><legend>Route</legend><p class="hint">Click the first point on the map.</p></fieldset>`;
  if (!draft.path) return `<fieldset><legend>Route</legend><p class="hint">No way through (impassable hexes).</p>
    <button type="button" data-a="route-undo">↶ Undo point</button><button type="button" data-a="route-clear">✖ Clear</button></fieldset>`;
  const st = routeStats(draft.path, draft.scene), [c, r] = unkey(draft.path.at(-1));
  return `<fieldset><legend>Route</legend><p style="margin:0 0 4px"><b>${st.hexes}</b> hexes, <b>${st.hard}</b> hard → about <b>${st.hexes + st.hard}</b> days
      ${info(c, r, draft.scene).name ? ` to <b>${esc(info(c, r, draft.scene).name)}</b>` : ""} · ${draft.points.length} point${draft.points.length > 1 ? "s" : ""}</p>
    <button type="button" data-a="route-go">✔ Start journey</button><button type="button" data-a="route-undo">↶ Undo point</button><button type="button" data-a="route-clear">✖ Clear</button></fieldset>`;
}
function routeStart(scene) {
  const t = companyToken(scene); if (!t) return null;
  return hexAt(t.x + (t.width * scene.grid.size) / 2, t.y + (t.height * scene.grid.size) / 2, scene);
}
/** add a waypoint; the path goes Company token → point 1 → point 2 … (cheapest path between each pair) */
export function routeAdd(h, scene = canvas.scene) {
  if (!companyToken(scene)) { ui.notifications.warn("Put the Company token on this map first — the route starts there."); return null; }
  if (draft.scene && draft.scene !== scene) routeClear(false);
  draft.scene = scene; draft.points.push({ c: h.c, r: h.r });
  return routeRecompute();
}
export function routeRecompute() {
  const scene = draft.scene ?? canvas.scene;
  let path = null;
  if (draft.points.length) {
    let from = routeStart(scene); path = [`${from.c}_${from.r}`];
    for (const p of draft.points) {
      const leg = route(from, p, scene);
      if (!leg) { path = null; break; }
      path.push(...leg.slice(1)); from = p;
    }
  }
  draft.path = path; routePreview = path; draw(); painter?.render();
  return path;
}
export function routeClear(rerender = true) {
  draft.points = []; draft.path = null; draft.scene = null; routePreview = null; draw();
  if (rerender) painter?.render();
}
/** start the journey on the drafted route (Journey start dialog prefilled, read-only counts) */
export async function routeConfirm() {
  const scene = draft.scene, path = draft.path;
  if (!path || path.length < 2) return ui.notifications.warn("Plan a route first.");
  if (currentLog()) return ui.notifications.warn("A journey is already in progress — end it first.");
  const st = routeStats(path, scene), [fc, fr] = unkey(path[0]), [tc, tr] = unkey(path.at(-1));
  const log = await journeyStart({ from: info(fc, fr, scene).name || undefined, to: info(tc, tr, scene).name || "", hexes: st.hexes, hard: st.hard, path, sceneId: scene.id });
  if (log) routeClear();
  return log;
}
/** shortcut (API/tests): one destination, then the confirmation dialog */
export async function planRoute(h, scene = canvas.scene) {
  routeClear(false);
  if (!routeAdd(h, scene)) return null;
  return routeConfirm();
}

/* keep the overlay in sync */
Hooks.on("canvasReady", () => { layer = null; gridGfx = null; if (overlayState.shown) draw(); });
Hooks.on("updateScene", (scene, changes) => { if (scene.id === canvas.scene?.id && foundry.utils.hasProperty(changes, `flags.${MOD}`)) draw(); });
Hooks.on("updateItem", item => { if (item.type === "journey-log" && overlayState.shown) draw(); });
