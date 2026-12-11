// Journey start / end and company rest (Core p.108-116), formerly world macros.
import { MOD, DialogV2, esc, gmIds, community, members, currentLog, currentLogId, jflag, arrivalRolls } from "./lib.mjs";

const ROLE = { guide: 1, scout: 2, lookout: 3, hunter: 4, none: 5 };
const SEASONS = ["", "Spring", "Summer", "Autumn", "Winter"];

export function roleOf(c, id) {
  const t = c.system.travel ?? {};
  return t.guide?.id === id ? ROLE.guide : (t.scouts ?? []).some(m => m.id === id) ? ROLE.scout
    : (t.lookouts ?? []).some(m => m.id === id) ? ROLE.lookout : (t.hunters ?? []).some(m => m.id === id) ? ROLE.hunter : ROLE.none;
}

/** opts (all optional, e.g. from the hex map): { from, to, hexes, hard, path, sceneId } */
export async function journeyStart(opts = {}) {
  if (!game.user.isGM) return ui.notifications.warn("GM only.");
  const c = community();
  if (!c) return ui.notifications.error("No Community actor found.");
  const travellers = (c.system.members ?? []).filter(m => roleOf(c, m.id) !== ROLE.none);
  if (!travellers.length) return ui.notifications.warn("Assign journey roles in the Community's Travel tab first.");
  const fromMap = Number.isFinite(opts.hexes);
  const f = await DialogV2.prompt({ window: { title: "Start a journey" },
    content: `
      <div class="form-group"><label>From</label><input name="from" value="${esc(opts.from ?? game.settings.get(MOD, "lastPlace") ?? "")}"></div>
      <div class="form-group"><label>To</label><input name="to" value="${esc(opts.to ?? "")}"></div>
      <div class="form-group"><label>Hexes on the path (not counting the start hex)</label><input type="number" name="hexes" value="${opts.hexes ?? 4}" min="1" ${fromMap ? "readonly" : ""}></div>
      <div class="form-group"><label>…of which hard terrain (+1 day each)</label><input type="number" name="hard" value="${opts.hard ?? 0}" min="0" ${fromMap ? "readonly" : ""}></div>
      ${fromMap ? `<p style="opacity:.75;font-size:.9em">Counted from the route on the hex map.</p>` : ""}
      <div class="form-group"><label>Year (Third Age)</label><input name="year" value="${esc(game.settings.get(MOD, "year"))}"></div>
      <div class="form-group"><label>Season</label><select name="season">${[1, 2, 3, 4].map(s => `<option value="${s}"${s === game.settings.get(MOD, "season") ? " selected" : ""}>${SEASONS[s]}</option>`).join("")}</select></div>
      <div class="form-group"><label>Players can open the log (shows days and events)</label><input type="checkbox" name="share"></div>
      <div class="form-group"><label>Announce the departure to players (no numbers)</label><input type="checkbox" name="announce" checked></div>
      <p>Travellers: ${travellers.map(m => esc(m.name)).join(", ")}</p>`,
    ok: { label: "Set out", callback: (e, b) => { const el = b.form.elements;
      return { from: el.from.value.trim(), to: el.to.value.trim(), hexes: Number(el.hexes.value) || 1, hard: Number(el.hard.value) || 0,
        year: el.year.value.trim(), season: Number(el.season.value), share: el.share.checked, announce: el.announce.checked }; } },
    rejectClose: false });
  if (!f) return;
  if (!f.to) return ui.notifications.warn("Destination is empty.");
  await game.settings.set(MOD, "year", f.year); await game.settings.set(MOD, "season", f.season);
  const folder = game.folders.find(x => x.type === "Item" && x.name === "Journeys") ?? await Folder.create({ name: "Journeys", type: "Item" });
  const log = await Item.create({
    name: `${f.from || "?"} → ${f.to}`, type: "journey-log", folder: folder.id,
    ...(game.settings.get(MOD, "journeyImage") ? { img: game.settings.get(MOD, "journeyImage") } : {}),
    ownership: { default: f.share ? CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER : CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE },
    system: { log: { year: { value: String(f.year) }, season: { value: f.season }, from: { value: f.from }, to: { value: f.to }, duration: { value: f.hexes + f.hard } },
      company: travellers.map(m => ({ name: m.name, role: roleOf(c, m.id), fatigue: 0 })), events: [] },
    flags: { [MOD]: { journey: { hexes: f.hexes, hard: f.hard, left: f.hexes, active: true, path: opts.path ?? null, sceneId: opts.sceneId ?? null, step: 0 } } }
  });
  await c.setFlag(MOD, "currentJourney", log.id);
  await game.settings.set(MOD, "safeRefuge", false);   // on the road: rests don't remove Fatigue
  const near = f.season <= 2 ? 2 : 1, season = SEASONS[f.season];
  await ChatMessage.create({ speaker: { alias: "Journey" }, whisper: gmIds(), content:
    `<h3>Journey started (GM)</h3><p><b>${esc(f.from)} → ${esc(f.to)}</b>, ${f.hexes} hexes${f.hard ? ` (${f.hard} hard terrain)` : ""}, ${season} ${esc(f.year)}.</p>
     <p>Planned length: <b>${f.hexes + f.hard} days</b>. Hexes left: <b>${f.hexes}</b>.</p>
     <p>Guide: <b>Marching test</b> (TRAVEL). Failure → event in ${near} hex${near > 1 ? "es" : ""}; success → 3 hexes +1 per Success icon.</p>` });
  if (f.announce) await ChatMessage.create({ speaker: { alias: "Journey" }, content:
    `<h3>The Company sets out</h3><p>From <b>${esc(f.from)}</b> towards <b>${esc(f.to)}</b>, in the ${season.toLowerCase()} of ${esc(f.year)}.</p>` });
  Hooks.callAll(`${MOD}.journeyStarted`, log);
  log.sheet.render(true);
  return log;
}

export async function journeyEnd() {
  if (!game.user.isGM) return ui.notifications.warn("GM only.");
  const c = community(), log = currentLog();
  if (!log) return ui.notifications.warn("No journey in progress (start one first).");
  const j = jflag(log) ?? { hexes: log.system.log.duration.value, hard: 0 };
  const names = ["", "Terrible Misfortune", "Despair", "Ill Choices", "Mishap", "Short Cut", "Chance-meeting", "Joyful Sight"];
  const events = log.system.toObject().events ?? [];
  const rows = events.map((e, i) => `<div class="form-group"><label>${i + 1}. ${names[e.type]} — ${esc(e.target)}</label>
    <select name="r${i}"><option value="">?</option><option value="ok"${e.result === "Success" ? " selected" : ""}>succeeded</option>
    <option value="fail"${e.result === "Failure" ? " selected" : ""}>failed</option></select></div>`).join("") || "<p>No events were logged.</p>";
  const res = await DialogV2.prompt({ window: { title: `End journey: ${log.name}` },
    content: `<p>Check each event's outcome (Mishap failed = +1 day, Short Cut succeeded = −1 day).</p>${rows}`,
    ok: { label: "Arrive", callback: (e, b) => events.map((_, i) => b.form.elements[`r${i}`].value) }, rejectClose: false });
  if (!res) return;
  let extra = 0;
  events.forEach((e, i) => {
    if (res[i]) e.result = res[i] === "ok" ? "Success" : "Failure";
    if (e.type === 4 && res[i] === "fail") extra += 1;
    if (e.type === 5 && res[i] === "ok") extra -= 1;
  });
  const days = Math.max(1, (j.hexes ?? 0) + (j.hard ?? 0) + extra);
  await log.update({ "system.events": events, "system.log.duration.value": days, [`flags.${MOD}.journey`]: { ...j, active: false } });
  await c.unsetFlag(MOD, "currentJourney");
  if (c.flags?.world?.currentJourney) await c.unsetFlag("world", "currentJourney");
  await game.settings.set(MOD, "safeRefuge", true);   // assume arrival at a refuge; untick in settings if not
  if (log.system.log.to?.value) await game.settings.set(MOD, "lastPlace", log.system.log.to.value);
  const fat = (log.system.toObject().company ?? []).map(x => `${esc(x.name)}: ${x.fatigue}`).join("<br>");
  await ChatMessage.create({ speaker: { alias: "Journey" }, whisper: gmIds(), content:
    `<h3>Arrived: ${esc(log.name)}</h3><p>The journey took <b>${days} days</b> (${j.hexes} hexes${j.hard ? ` + ${j.hard} hard` : ""}${extra ? `, ${extra > 0 ? "+" : ""}${extra} from events` : ""}).</p>
     <p><b>Fatigue gained on the road</b><br>${fat}</p>
     <p>Next: the <b>Arrival</b> card — every hero with Fatigue rolls <b>TRAVEL</b>; a success removes 1 Fatigue +1 per icon, applied at once.
     Leftover Fatigue goes at 1 per Prolonged Rest in a safe place (automatic on the sheet's Prolonged Rest, or use <b>Company rest</b>).</p>` });
  Hooks.callAll(`${MOD}.journeyEnded`, log);
  const tired = members(c).filter(a => (a.system.resources.travelLoad?.value ?? 0) > 0);
  if (tired.length) await arrivalRolls(log.name, tired.map(a => a.id));
  else await ChatMessage.create({ speaker: { alias: "Journey" }, whisper: gmIds(), content: "<p>Nobody has Fatigue — no arrival roll needed.</p>" });
  return log;
}

export async function companyRest() {
  if (!game.user.isGM) return ui.notifications.warn("GM only.");
  const ms = members();
  if (!ms.length) return ui.notifications.error("No Community members found.");
  const rows = ms.map(a => `<div class="form-group"><label>${esc(a.name)} (Fatigue ${a.system.resources.travelLoad?.value ?? 0})</label>
    <input type="number" name="${a.id}" value="${(a.system.resources.travelLoad?.value ?? 0) > 0 ? 1 : 0}" min="0" max="20"></div>`).join("");
  const res = await DialogV2.prompt({ window: { title: "Company rest — remove Fatigue" },
    content: `<p>Fatigue to remove per hero (a Prolonged Rest in a safe place = 1; 0 to skip someone).</p>${rows}`,
    ok: { label: "Apply", callback: (ev, b) => Object.fromEntries(ms.map(a => [a.id, Number(b.form.elements[a.id].value) || 0])) }, rejectClose: false });
  if (!res) return;
  const lines = [];
  for (const a of ms) {
    const before = a.system.resources.travelLoad?.value ?? 0, after = Math.max(0, before - res[a.id]);
    if (after !== before) await a.update({ "system.resources.travelLoad.value": after });
    lines.push(`${esc(a.name)}: ${before} → <b>${after}</b>`);
  }
  return ChatMessage.create({ speaker: { alias: "Rest" }, content: `<h3>Fatigue recovered</h3>${lines.join("<br>")}` });
}
