// Session record: mark where a session starts, and at the end write the chat of that session into a Journal page
// that reads like a log (who rolled what, results, journeys, councils, fights). Whispers to the GM are left out
// unless asked for.
import { MOD, DialogV2, esc } from "./lib.mjs";

Hooks.once("init", () => {
  game.settings.register(MOD, "sessionStart", { scope: "world", config: false, type: Number, default: 0 });
  game.settings.register(MOD, "sessionNumber", { scope: "world", config: false, type: Number, default: 0 });
});

/** one readable line (HTML) for a chat message, or null to skip it */
export function lineFor(m, { gmNotes = false } = {}) {
  if (m.whisper?.length && !gmNotes) return null;
  const roll = m.rolls?.[0], rd = roll?.data;
  const who = esc(rd?.flavor?.owner?.name || m.speaker?.alias || m.author?.name || "?");
  const time = new Date(m.timestamp).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  let text;
  if (rd?.flavor?.action) {
    // tor2e roll: "Awareness vs TN 14 — Success, 2 icons (Feat 7 · 6 4)"
    let ok = null, icons = 0, faces = "";
    try { ok = roll.isSuccess?.(); icons = Number(roll.rollNbOfTengwarRunes?.() ?? 0) || 0; } catch {}
    try { faces = roll.dice.map(d => d.results.filter(r => r.active !== false).map(r => /Feat/.test(d.constructor.name) ? (r.result === 11 ? "👁" : r.result === 12 ? "ᚱ" : r.result) : r.result).join(" ")).join(" · "); } catch {}
    const target = rd.flavor.targetName && rd.flavor.targetName !== rd.flavor.owner?.name ? ` → ${esc(rd.flavor.targetName)}` : "";
    text = `${esc(rd.flavor.action)}${target}${rd.difficulty ? ` vs TN ${rd.difficulty}` : ""}${ok === null ? "" : ` — <b>${ok ? "Success" : "Failure"}</b>${ok && icons ? `, ${icons} icon${icons > 1 ? "s" : ""}` : ""}`}${faces ? ` <span style="opacity:.7">(${faces})</span>` : ""}`;
  } else {
    const div = document.createElement("div");
    div.innerHTML = m.content ?? "";
    div.querySelectorAll("button, .th-row-buttons, .dice-tooltip, img, script, style").forEach(e => e.remove());
    const h = div.querySelector("h3")?.textContent?.trim();
    div.querySelector("h3")?.remove();
    const body = div.textContent.replace(/\s+/g, " ").trim();
    if (roll && !h && /^\d+$/.test(body)) text = `${esc(roll.formula)} = ${body}`;
    else text = `${h ? `<b>${esc(h)}</b>${body ? " — " : ""}` : ""}${esc(body.length > 400 ? body.slice(0, 400) + "…" : body)}`;
  }
  if (!text || text === "—") return null;
  return `<p><span style="opacity:.6">${time}</span> <b>${who}</b>${m.whisper?.length ? " <i>(GM)</i>" : ""}: ${text}</p>`;
}

export async function sessionTool() {
  if (!game.user.isGM) return;
  const start = game.settings.get(MOD, "sessionStart"), n = game.settings.get(MOD, "sessionNumber");
  const since = start ? new Date(start).toLocaleString() : "never";
  const count = game.messages.filter(m => m.timestamp >= start).length;
  const r = await DialogV2.wait({ window: { title: "Session log" },
    content: `<p>Current session: <b>${n ? `#${n}` : "—"}</b>, started ${esc(since)} (${count} chat messages since).</p>
      <div class="form-group"><label>Include GM-only messages</label><input type="checkbox" name="gm"></div>
      <div class="form-group"><label>Title</label><input name="title" value="Session ${n || 1} — ${new Date().toLocaleDateString()}"></div>`,
    buttons: [
      { action: "start", label: "▶ Start a new session", callback: () => ({ action: "start" }) },
      { action: "write", label: "📜 Write the session log", default: true, callback: (e, b) => ({ action: "write", gm: b.form.elements.gm.checked, title: b.form.elements.title.value }) }],
    rejectClose: false });
  if (!r) return;
  if (r.action === "start") return startSession();
  return writeLog({ gmNotes: r.gm, title: r.title });
}
export async function startSession() {
  const n = game.settings.get(MOD, "sessionNumber") + 1;
  await game.settings.set(MOD, "sessionStart", Date.now());
  await game.settings.set(MOD, "sessionNumber", n);
  await ChatMessage.create({ speaker: { alias: "Loremaster" }, content: `<h3>Session ${n} begins</h3>` });
  return n;
}
export async function writeLog({ gmNotes = false, title = null, since = null } = {}) {
  const start = since ?? game.settings.get(MOD, "sessionStart");
  const lines = game.messages.filter(m => m.timestamp >= start).map(m => lineFor(m, { gmNotes })).filter(Boolean);
  const folder = game.folders.find(f => f.type === "JournalEntry" && f.name === "Session logs") ?? await Folder.create({ name: "Session logs", type: "JournalEntry" });
  const name = title || `Session ${game.settings.get(MOD, "sessionNumber") || 1} — ${new Date().toLocaleDateString()}`;
  const entry = await JournalEntry.create({ name, folder: folder.id, ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER },
    pages: [{ name: "Chronicle", type: "text", text: { content: `<h2>${esc(name)}</h2>${lines.join("\n") || "<p>Nothing was said.</p>"}` } }] });
  ui.notifications.info(`Session log written: ${name} (${lines.length} lines).`);
  entry.sheet.render(true);
  return entry;
}
