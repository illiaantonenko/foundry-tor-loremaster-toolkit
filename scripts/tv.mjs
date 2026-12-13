// Home table: one shared player account on the TV ("Table") that owns every hero — full sheets, a clean screen,
// big public chat — while the Loremaster plays on a PC. Online sessions are unaffected (other users keep the normal UI).
import { MOD, SOCKET, DialogV2, esc, community, isMainGM } from "./lib.mjs";

const isTv = (u = game.user) => !!u?.getFlag(MOD, "tv");

Hooks.once("init", () => {
  game.settings.register(MOD, "tvFollowGM", { scope: "world", config: true, type: Boolean, default: true,
    name: "TV follows the Loremaster's view", hint: "The TV account shows the same scene, position and zoom as the GM's screen." });
});

/* the GM's view is sent to the TV (scene, centre, zoom), at most a few times per second */
let sendTimer = null;
Hooks.on("canvasPan", (c, view) => {
  if (!game.user.isGM || !isMainGM() || !game.settings.get(MOD, "tvFollowGM") || !game.users.some(u => u.active && isTv(u))) return;
  clearTimeout(sendTimer);
  sendTimer = setTimeout(() => game.socket.emit(SOCKET, { type: "tvView", scene: canvas.scene?.id, x: view.x, y: view.y, scale: view.scale }), 250);
});
Hooks.on("canvasReady", () => {
  if (game.user.isGM && isMainGM() && game.settings.get(MOD, "tvFollowGM") && game.users.some(u => u.active && isTv(u)))
    game.socket.emit(SOCKET, { type: "tvView", scene: canvas.scene?.id, ...canvas.scene?._viewPosition });
});
async function followView(d) {
  if (!isTv() || !game.settings.get(MOD, "tvFollowGM")) return;
  if (d.scene && canvas.scene?.id !== d.scene) { const sc = game.scenes.get(d.scene); if (sc?.testUserPermission(game.user, "OBSERVER") || sc?.active) await sc.view(); }
  if (Number.isFinite(d.x)) canvas.animatePan({ x: d.x, y: d.y, scale: d.scale, duration: 300 });
}

Hooks.once("ready", () => {
  game.socket.on(SOCKET, d => { if (d?.type === "tvView") followView(d); });
  if (!isTv()) return;
  document.body.classList.add("tk-tv");
  buildTvLog();
});

/* ---------- TV chronicle: our own big, auto-scrolling chat panel (Foundry's sidebar is hidden on the TV) ---------- */
const TV_MAX = 40;
async function addToTvLog(message, animate = true) {
  const box = document.getElementById("tk-tv-log-list"); if (!box || !message.visible) return;
  if (message.whisper?.length && !message.whisper.includes(game.user.id)) return;
  let el;
  try { el = await message.renderHTML(); } catch (e) { console.warn(MOD, e); return; }
  if (!el) return;
  el.querySelectorAll(".message-delete, .message-metadata a, .th-row-buttons, button[data-th]").forEach(x => x.remove());
  el.classList.add("tk-tv-msg"); if (animate) el.classList.add("tk-tv-new");
  el.dataset.tkId = message.id;
  box.append(el);
  while (box.children.length > TV_MAX) box.firstElementChild.remove();
  box.scrollTo({ top: box.scrollHeight, behavior: animate ? "smooth" : "auto" });
}
async function buildTvLog() {
  if (document.getElementById("tk-tv-log")) return;
  const panel = document.createElement("section");
  panel.id = "tk-tv-log";
  panel.innerHTML = `<header>${game.world.title}</header><div id="tk-tv-log-list"></div>`;
  document.body.append(panel);
  for (const m of game.messages.contents.slice(-TV_MAX)) await addToTvLog(m, false);
}
Hooks.on("createChatMessage", m => { if (isTv()) addToTvLog(m); });
Hooks.on("updateChatMessage", async m => {
  if (!isTv()) return;
  const old = document.querySelector(`#tk-tv-log-list [data-tk-id="${m.id}"]`); if (!old) return addToTvLog(m);
  const el = await m.renderHTML(); if (!el) return;
  el.querySelectorAll(".message-delete, .th-row-buttons, button[data-th]").forEach(x => x.remove());
  el.classList.add("tk-tv-msg"); el.dataset.tkId = m.id; old.replaceWith(el);
});
Hooks.on("deleteChatMessage", m => document.querySelector(`#tk-tv-log-list [data-tk-id="${m.id}"]`)?.remove());
Hooks.on("updateUser", (user, changes) => {
  if (user.id === game.user.id && foundry.utils.hasProperty(changes, `flags.${MOD}`)) document.body.classList.toggle("tk-tv", isTv());
});

/** GM tool: create or pick the TV account, give it every hero, switch its TV layout on/off */
export async function homeTable() {
  if (!game.user.isGM) return;
  const players = game.users.filter(u => !u.isGM);
  const heroes = (community()?.system.members ?? []).map(m => game.actors.get(m.id)).filter(Boolean);
  const all = heroes.length ? heroes : game.actors.filter(a => a.type === "character");
  const tv = players.find(u => isTv(u));
  const f = await DialogV2.prompt({ window: { title: "Home table (TV)" },
    content: `<p>One player account for the TV at the table: it owns every hero (full sheets), shows a clean screen with a big chat,
      and can type physical dice. Log in with it on the TV; the Loremaster plays on the PC.</p>
      <div class="form-group"><label>TV account</label><select name="user"><option value="__new">➕ create "Table"</option>
        ${players.map(u => `<option value="${u.id}"${u === tv ? " selected" : ""}>${esc(u.name)}${isTv(u) ? " (TV now)" : ""}</option>`).join("")}</select></div>
      <div class="form-group"><label>Give it every hero and the Company (owner)</label><input type="checkbox" name="own" checked></div>
      <div class="form-group"><label>TV layout (no toolbars, big chat)</label><input type="checkbox" name="layout" checked></div>
      <div class="form-group"><label>Trusted Player (may type physical dice)</label><input type="checkbox" name="trusted" checked></div>
      <p style="opacity:.75;font-size:.9em">Heroes: ${all.map(a => esc(a.name)).join(", ") || "none"}.</p>`,
    ok: { label: "Apply", callback: (e, b) => { const el = b.form.elements; return { user: el.user.value, own: el.own.checked, layout: el.layout.checked, trusted: el.trusted.checked }; } },
    rejectClose: false });
  if (!f) return;
  let user = game.users.get(f.user);
  if (f.user === "__new") user = game.users.getName("Table") ?? await User.create({ name: "Table", role: CONST.USER_ROLES.TRUSTED, password: "" });
  if (!user) return;
  if (f.trusted && user.role < CONST.USER_ROLES.TRUSTED) await user.update({ role: CONST.USER_ROLES.TRUSTED });
  for (const u of players) if (u !== user && isTv(u) && f.layout) await u.unsetFlag(MOD, "tv");
  await user.setFlag(MOD, "tv", f.layout);
  if (f.own) for (const a of all) if (a.ownership[user.id] !== CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER)
    await a.update({ [`ownership.${user.id}`]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER });
  // the Company too (Fellowship points, travel roles), and as the account's character (no "choose a character" prompt)
  const company = community();
  if (company) {
    if (company.ownership[user.id] !== CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER) await company.update({ [`ownership.${user.id}`]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER });
    if (!user.character) await user.update({ character: company.id });
  }
  ui.notifications.info(`${user.name}: ${f.layout ? "TV layout" : "normal layout"}${f.own ? `, owns ${all.length} heroes` : ""}. Log in as ${user.name} on the TV.`);
  return user;
}
export { isTv };
