// TOR2e Loremaster's Toolkit — Loremaster automation for The One Ring 2e (tor2e system).
// Roll requests (GM / player / physical dice / verdict), journeys, Shadow tests, Council, Skill Endeavour,
// treasure hoards, Eye Awareness, combat helpers. Rules are referenced by page of the Core Rules; no book text is included.
export const MOD = "tor2e-loremaster-toolkit";
export const SOCKET = `module.${MOD}`;
export const { DialogV2 } = foundry.applications.api;
export const gmIds = () => game.users.filter(u => u.isGM).map(u => u.id);
export const isMainGM = () => game.user === game.users.activeGM;
export const esc = s => foundry.utils.escapeHTML(String(s ?? ""));
export const S = key => game.settings.get(MOD, key);

/* ===================== settings ===================== */
Hooks.once("init", () => {
  const reg = (key, type, def, name, hint, extra = {}) => game.settings.register(MOD, key, { name, hint, scope: "world", config: true, type, default: def, ...extra });
  reg("safeRefuge", Boolean, true, "Company is in a safe refuge",
    "When on, the system's Prolonged Rest also removes 1 Fatigue (Core p.111). Journey start turns it off, Journey end back on.");
  reg("eyeEnabled", Boolean, false, "Track Eye Awareness (optional rule, Core p.169)",
    "Count +1 for each Eye of Sauron on a hero's roll outside combat and +Shadow gained outside combat; alert the GM at the Hunt threshold.");
  reg("huntRegion", String, "wild", "Hunt threshold region", "Region the Company is in (sets the Hunt threshold: Border 18, Wild 16, Dark 14).",
    { choices: { border: "Border Land (18)", wild: "Wild Land (16)", dark: "Dark Land (14)" } });
  reg("autoDamage", Boolean, true, "Apply combat damage automatically",
    "Run the system's 'Apply all' (damage, Weary, Wounded, Out of combat) as soon as an attack result card appears.");
  reg("combatChecks", Boolean, true, "Combat rules helper",
    "In the roll dialog: double shield Parry in opening volleys, block ranged weapons in close combat unless Rearward, warn on a second attack per round, spend Hate/Resolve for +1d.");
  reg("showDice", Boolean, true, "Show dice faces on roll cards", "Open the dice part of every tor2e roll card in chat, so the Feat die and Success dice are visible without a click.");
  reg("cardWindows", Boolean, true, "Councils and endeavours in a tracker window", "Open Council and Skill endeavour cards in a small window that stays in view while new rolls fill the chat.");
  reg("journeyImage", String, "", "Journey Log picture", "Image for the 'Journey path' box of new Journey Logs (e.g. your region map). Empty = the system default.", { filePicker: "image" });
  game.settings.register(MOD, "year", { scope: "world", config: false, type: String, default: "2965" });
  game.settings.register(MOD, "season", { scope: "world", config: false, type: Number, default: 2 });
  game.settings.register(MOD, "lastPlace", { scope: "world", config: false, type: String, default: "" });
  reg("huntModifier", Number, 0, "Hunt threshold modifier", "Extra modifier from precautions or a powerful protector (Core p.172).");
});

/* ===================== helpers ===================== */
export function community() {
  return game.actors.get(game.settings.get("tor2e", "communityCurrentActor")) ?? game.actors.find(a => a.type === "community");
}
export function members(c = community()) { return (c?.system.members ?? []).map(m => game.actors.get(m.id)).filter(Boolean); }
export function travellers(c = community()) {
  const t = c?.system.travel ?? {};
  const ids = [t.guide?.id, ...[t.scouts, t.lookouts, t.hunters].flat().map(m => m?.id)].filter(Boolean);
  return [...new Set(ids.length ? ids : (c?.system.members ?? []).map(m => m.id))].map(id => game.actors.get(id)).filter(Boolean);
}
export const SKILLS = ["awe", "athletics", "awareness", "hunting", "song", "craft", "enhearten", "travel", "insight", "healing",
  "courtesy", "battle", "persuade", "stealth", "scan", "explore", "riddle", "lore"];
/** ref = "skill:explore" | "stature:valour" */
export function statOf(actor, ref) {
  const [kind, key] = ref.split(":");
  const s = kind === "stature" ? actor.system.stature?.[key] : actor.system.commonSkills?.[key];
  if (!s) return null;
  const fromAE = kind === "skill" ? (actor.system?.bonuses?.commonSkills?.[key] ?? 0) : 0;
  return { s, label: game.i18n.localize(s.label), rank: Math.max(0, Number(s.value) + fromAE),
    tn: actor.extendedData.getTn(s.roll.associatedAttribute), favoured: !!s.favoured?.value, magical: !!s.magical?.value };
}
export const refLabel = ref => { const [k, key] = ref.split(":"); return game.i18n.localize(k === "stature" ? `tor2e.statureStats.${key}` : `tor2e.commonSkills.${key}`); };

/** add n to a numeric path on many actors in ONE database call (clamped to [0, max]) */
export async function bulkAdd(actors, path, n, maxPath) {
  const updates = actors.map(a => {
    const v = foundry.utils.getProperty(a, path) ?? 0;
    const max = maxPath ? foundry.utils.getProperty(a, maxPath) : undefined;
    return { _id: a.id, [path]: Math.max(0, max !== undefined ? Math.min(max, v + n) : v + n) };
  });
  if (updates.length) await Actor.implementation.updateDocuments(updates);
}

/* ===================== ways to get a result ===================== */
export async function rollStat(actor, ref, bonus = 0) {
  const st = statOf(actor, ref);
  if (!st) { ui.notifications.error(`${actor.name}: no ${ref}`); return null; }
  const { taskCheck } = await import("/systems/tor2e/modules/sheets/dice.js");
  const roll = await taskCheck({
    actor, user: game.user,
    action: { value: st.rank, name: st.label, type: ref.startsWith("stature") ? "stature" : "skill", img: st.s.img || null },
    difficulty: st.tn, askForOptions: true, bonusPenaltyDiceAdded: bonus,
    wearyRoll: actor.getWeary(), isMagicalSuccess: st.magical, favouredRoll: st.favoured,
    illFavouredRoll: actor.getIllFavoured(), miserableRoll: actor.getMiserable()
  });
  if (!roll || typeof roll.isSuccess !== "function") return null;
  const icons = Number(roll.rollNbOfTengwarRunes?.() ?? 0) || 0;
  return { success: roll.isSuccess(), icons, how: "rolled in Foundry", dice: facesOf(roll) };
}
export const featLabel = v => v === 11 ? "👁" : v === 12 ? "ᚱ" : String(v);
/** "Feat 7 · 4 2 6" from a tor2e roll (a discarded favoured/ill-favoured Feat die is struck through) */
export function facesOf(roll) {
  const dice = roll?.dice ?? [];
  const feat = dice.filter(d => /Feat/i.test(d.constructor?.name));
  const f = feat.flatMap(d => d.results.map(r => r.active === false || r.discarded ? `<s>${featLabel(r.result)}</s>` : featLabel(r.result))).join(" ");
  const sd = dice.filter(d => !feat.includes(d)).flatMap(d => d.results.filter(r => r.active !== false).map(r => r.result)).join(" ");
  return `Feat ${f || "?"}${sd ? ` · ${sd}` : ""}`;
}

export async function physicalDice(actor, info) {
  const weary = actor?.getWeary?.() ?? false;
  const miserable = actor?.getMiserable?.() ?? false;
  const feats = [["12", "ᚱ Gandalf rune"], ...Array.from({ length: 10 }, (_, i) => [String(10 - i), String(10 - i)]), ["11", "👁 Eye of Sauron"]];
  const r = await DialogV2.prompt({ window: { title: `Physical dice: ${actor?.name} — ${info.label} vs TN ${info.tn}` },
    content: `<p>Normally ${Math.max(0, info.rank + (info.bonus ?? 0))} Success dice${info.favoured ? ", favoured (keep the best Feat die)" : ""}.
      ${weary ? "<br><b>Weary:</b> Success dice showing 1–3 count as 0." : ""}${miserable ? "<br><b>Miserable:</b> an Eye is an automatic failure." : ""}</p>
      <div class="form-group"><label>Feat die (the one you keep)</label>
        <select name="feat">${feats.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select></div>
      <div class="form-group"><label>Success dice (e.g. 6 4 2)</label><input name="succ" placeholder="space separated"></div>`,
    ok: { label: "Check", callback: (e, b) => ({ feat: Number(b.form.elements.feat.value), succ: b.form.elements.succ.value }) },
    rejectClose: false });
  if (!r) return null;
  return evaluatePhysical(r.feat, r.succ, info.tn, { weary, miserable });
}
/** pure: Feat value (1-10, 11 Eye, 12 Gandalf) + success dice string → result (Core p.19-21) */
export function evaluatePhysical(feat, succ, tn, { weary = false, miserable = false } = {}) {
  const sd = (String(succ).match(/\d/g) ?? []).map(Number).filter(n => n >= 1 && n <= 6);
  const icons = sd.filter(n => n === 6).length;
  const total = (feat >= 11 ? 0 : feat) + sd.reduce((a, n) => a + (weary && n <= 3 ? 0 : n), 0);
  let success, why;
  if (feat === 11 && miserable) { success = false; why = "Eye while Miserable: automatic failure"; }
  else if (feat === 12) { success = true; why = "Gandalf rune: automatic success"; }
  else { success = total >= tn; why = `total ${total} vs TN ${tn}`; }
  return { success, icons: success ? icons : 0, eye: feat === 11, dice: `Feat ${featLabel(feat)}${sd.length ? ` · ${sd.join(" ")}` : ""}`,
    how: `physical dice (${why}${success && icons ? `, ${icons} icon${icons > 1 ? "s" : ""}` : ""})` };
}

export async function manualVerdict() {
  return DialogV2.wait({ window: { title: "Result" },
    content: `<p>Did the roll succeed?</p><div class="form-group"><label>Success icons (for Shadow tests / marching)</label><input type="number" name="icons" value="0" min="0" max="6"></div>`,
    buttons: [
      { action: "ok", label: "✔ Success", callback: (e, b) => ({ success: true, icons: Number(b.form.elements.icons.value) || 0, how: "decided by the GM" }) },
      { action: "fail", label: "✖ Failure", callback: () => ({ success: false, icons: 0, how: "decided by the GM" }) }],
    rejectClose: false });
}

/* ===================== generic roll request (one or many heroes) ===================== */
// state: { kind:"group", purpose:"check"|"shadow"|"march", ref, bonus, hideTN, share, rows:[{heroId, res}], shadow?, march? }
export function rowButtons(i) {
  return `<span class="th-row-buttons" style="white-space:nowrap">
    <button type="button" data-th="g-roll" data-row="${i}" title="${S("tableDice") ? "Enter the table dice (full system roll)" : "Roll here (GM)"}">🎲</button>
    <button type="button" data-th="g-ask" data-row="${i}" title="Ask the player">📨</button>
    <button type="button" data-th="g-physical" data-row="${i}" title="Physical dice">✋</button>
    <button type="button" data-th="g-manual" data-row="${i}" title="GM decides">⚖</button></span>`;
}
export const rowRef = (st, r) => r.ref ?? st.ref;
export const rowBonus = (st, r) => r.bonus ?? st.bonus ?? 0;
export const diceTxt = b => b > 0 ? ` +${b}d` : b < 0 ? ` ${b}d` : "";
export function groupCard(st) {
  const label = refLabel(st.ref);
  const mixed = st.rows.some(r => r.ref && r.ref !== st.ref) || ["council", "endeavour"].includes(st.purpose);
  const rows = st.rows.map((r, i) => {
    const a = game.actors.get(r.heroId), info = a ? statOf(a, rowRef(st, r)) : null;
    const res = r.res ? `${r.res.success ? "✅" : "❌"}${r.res.icons ? ` ${"ᚱ".repeat(Math.min(r.res.icons, 6))}` : ""}
       ${r.res.dice ? `<span style="font-size:.9em">${r.res.dice}</span>` : ""}<br><span style="opacity:.7;font-size:.8em">${esc(r.res.how)}</span>${r.res.note ? `<br><b>${r.res.note}</b>` : ""}`
      : r.pending ? "⏳ waiting for the player…" : rowButtons(i);
    const what = mixed ? `${r.intro ? "Introduction: " : ""}${refLabel(rowRef(st, r))} · ` : "";
    return `<tr><td><b>${esc(a?.name ?? "?")}</b><br><span style="opacity:.7;font-size:.85em">${what}${info ? `${info.rank}d${diceTxt(rowBonus(st, r))} vs TN ${info.tn}${info.favoured ? ", fav." : ""}` : ""}</span></td><td>${res}</td></tr>`;
  }).join("");
  const all = st.rows.some(r => !r.res && !r.pending) ? `<div style="display:flex;gap:4px;margin-top:4px">
      <button type="button" data-th="g-ask-all">📨 Ask all players</button><button type="button" data-th="g-roll-all">🎲 ${S("tableDice") ? "Enter all table dice" : "Roll all here"}</button></div>` : "";
  if (st.purpose === "council" || st.purpose === "endeavour") return extendedCard(st, rows, all);
  const title = st.purpose === "shadow" ? `Shadow test — ${esc(st.shadow.source)} (${st.shadow.points} Shadow)`
    : st.purpose === "march" ? `Marching test — ${esc(st.march.name)}` : st.purpose === "arrival" ? `Arrival — ${esc(st.arrival?.name ?? "journey")}` : st.title ? esc(st.title) : `${label} roll`;
  const sub = st.purpose === "shadow" ? " · each success removes 1 Shadow, +1 per icon"
    : st.purpose === "arrival" ? " · each success removes 1 Fatigue, +1 per icon (a mount's Vigour first, Core p.111)" : "";
  return `<div class="th-card"><h3>${title}</h3><p style="opacity:.8">${label}${diceTxt(st.bonus)}${sub}</p>${st.note ? `<p style="font-size:.9em">${st.note}</p>` : ""}
    <table style="width:100%">${rows}</table>${all}${st.summary ?? ""}</div>`;
}

export const ALIAS = { shadow: "Shadow", march: "Journey", arrival: "Journey", council: "Council", endeavour: "Endeavour" };
export async function createGroup(st) {
  const open = ["council", "endeavour"].includes(st.purpose) && st.share;   // players watch the progress (buttons are hidden for them)
  return ChatMessage.create({ speaker: { alias: ALIAS[st.purpose] ?? "Roll" },
    whisper: open ? [] : gmIds(), content: groupCard(st), flags: { [MOD]: st } });
}

/** hero checkboxes, nothing ticked, with All / None buttons; wirePicker() keeps OK disabled until someone is ticked */
export function heroPicker(heroes, legend) {
  return `<fieldset class="th-pick"><legend>${legend}</legend>
    <div style="display:flex;gap:4px;margin-bottom:4px"><button type="button" data-pick="all">☑ All</button><button type="button" data-pick="none">☐ None</button></div>
    ${heroes.map(a => `<label style="display:block"><input type="checkbox" name="h" value="${a.id}"> ${esc(a.name)}</label>`).join("")}</fieldset>`;
}
export function wirePicker(dialog, max = Infinity) {
  const el = dialog.element, ok = el.querySelector("footer button[data-action]");
  const upd = () => { const n = el.querySelectorAll("input[name=h]:checked").length; if (ok) ok.disabled = n === 0 || n > max; };
  el.querySelectorAll("[data-pick]").forEach(b => b.addEventListener("click", e => {
    e.preventDefault(); el.querySelectorAll("input[name=h]").forEach(c => { c.checked = b.dataset.pick === "all"; }); upd(); }));
  el.addEventListener("change", upd); upd();
}
export const picked = b => [...b.form.querySelectorAll("input[name=h]:checked")].map(x => x.value);
export const noneWarn = () => { ui.notifications.warn("Tick at least one hero."); return null; };
export const heroesOfCompany = () => members().length ? members() : game.actors.filter(a => a.type === "character");
export const ROLL_OPTS = () => [["stature:valour", "VALOUR"], ["stature:wisdom", "WISDOM"], ...SKILLS.map(k => [`skill:${k}`, refLabel(`skill:${k}`)])];
export const optionsHtml = (opts, sel) => opts.map(([v, l]) => `<option value="${v}"${v === sel ? " selected" : ""}>${esc(l)}</option>`).join("");

/** preset (optional): { ref, bonus, heroes:[ids], share, title, note, tag, skipDialog } — tag is passed to the rowResolved hook */
export async function requestRolls(preset = {}) {
  if (!game.user.isGM) return ui.notifications.warn("GM only.");
  const heroes = heroesOfCompany();
  const make = f => createGroup({ kind: "group", purpose: "check", ref: f.ref, bonus: f.bonus, share: f.share, title: preset.title ?? null, note: preset.note ?? null,
    tag: preset.tag ?? null, rows: f.heroes.map(heroId => ({ heroId, res: null })) });
  if (preset.skipDialog && preset.ref && preset.heroes?.length) return make({ ref: preset.ref, bonus: preset.bonus ?? 0, share: !!preset.share, heroes: preset.heroes });
  const f = await DialogV2.prompt({ window: { title: preset.title ?? "Ask for a roll" },
    content: `${preset.note ? `<p style="opacity:.8">${preset.note}</p>` : ""}<div class="form-group"><label>Roll</label><select name="ref">${optionsHtml(ROLL_OPTS(), preset.ref)}</select></div>
      <div class="form-group"><label>Bonus / penalty dice</label><input type="number" name="bonus" value="${preset.bonus ?? 0}" min="-3" max="3"></div>
      ${heroPicker(heroes, "Who rolls")}
      <div class="form-group"><label>Show the summary to players</label><input type="checkbox" name="share"></div>`,
    render: (e, d) => { wirePicker(d); if (preset.heroes) { d.element.querySelectorAll("input[name=h]").forEach(c => { c.checked = preset.heroes.includes(c.value); }); d.element.dispatchEvent(new Event("change")); } },
    ok: { label: "Create", callback: (e, b) => { const heroes = picked(b); if (!heroes.length) return noneWarn();
      return { ref: b.form.elements.ref.value, bonus: Number(b.form.elements.bonus.value) || 0, heroes, share: b.form.elements.share.checked }; } },
    rejectClose: false });
  if (!f?.heroes?.length) return;
  return make(f);
}

/* ===================== Shadow ===================== */
export const SHADOW_SOURCES = { dread: { label: "Dread", ref: "stature:valour" }, greed: { label: "Greed", ref: "stature:wisdom" },
  sorcery: { label: "Sorcery", ref: "stature:wisdom" }, misdeed: { label: "Misdeed", ref: null } };
// typical causes with their Shadow points (Core p.137 Dread, p.159 Greed, p.138 Misdeeds; Sorcery comes from the foe's ability)
export const SHADOW_CAUSES = {
  dread: [[1, "Tragic event: serious accident, death in the family, catastrophe"], [2, "Gruesome killing, dreadful experience, Orc-work"],
    [3, "Harrowing: torture, haunted by a Wight"], [4, "The power of the Enemy: a Shadow army, the Eye in a Palantír"]],
  greed: [[1, "Tainted Marvellous Artefact (found on an Eye)"], [2, "Tainted Wondrous Item (Eye)"], [3, "Tainted Famous Weapon or Armour (Eye)"]],
  sorcery: [[1, "As the foe's Fell ability says (usually 1–3)"], [2, "Strong spell"], [3, "Powerful spell"]],
  misdeed: [[1, "Violent threats, malicious lies, heedless cruelty"], [2, "Manipulating others, abusing authority, deliberate cruelty"],
    [3, "Theft or plunder, oathbreaking, cowardice, treachery"], [4, "Torture; killing a surrendered foe or harmless folk"],
    ["4s", "Murder; willingly serving the Enemy (4 + 1 Shadow Scar)"]]
};

export async function shadowTest(preset = {}) {
  if (!game.user.isGM) return ui.notifications.warn("GM only.");
  const heroes = heroesOfCompany();
  const causeOpts = src => SHADOW_CAUSES[src].map(([v, l]) => `<option value="${v}">${String(v).replace("s", "+Scar")} — ${esc(l)}</option>`).join("") + `<option value="custom">Other — type the points</option>`;
  const src0 = preset.src ?? "dread";
  const f = await DialogV2.prompt({ window: { title: "Shadow test" },
    content: `<div class="form-group"><label>Source</label><select name="src">
        ${Object.entries({ dread: "Dread — roll VALOUR", greed: "Greed — roll WISDOM (Core p.138)", sorcery: "Sorcery — roll WISDOM", misdeed: "Misdeed — no roll, no reduction" })
          .map(([v, l]) => `<option value="${v}"${v === src0 ? " selected" : ""}>${l}</option>`).join("")}</select></div>
      <div class="form-group"><label>Cause</label><select name="cause">${causeOpts(src0)}</select></div>
      <div class="form-group"><label>Shadow points</label><input type="number" name="pts" value="${preset.pts ?? 1}" min="1" max="10"></div>
      <p style="opacity:.75;font-size:.9em">Each hero who passes the roll removes 1 point, +1 per Success icon.</p>
      ${heroPicker(heroes, "Heroes")}
      <div class="form-group"><label>Show the outcome to players</label><input type="checkbox" name="share" checked></div>`,
    render: (e, d) => {
      wirePicker(d);
      const el = d.element.querySelector("form") ?? d.element, src = el.querySelector("[name=src]"), cause = el.querySelector("[name=cause]"), pts = el.querySelector("[name=pts]");
      const sync = () => { if (cause.value !== "custom") pts.value = parseInt(cause.value); };
      src.addEventListener("change", () => { cause.innerHTML = causeOpts(src.value); sync(); });
      cause.addEventListener("change", sync);
      if (preset.pts) { const o = [...cause.options].find(o => parseInt(o.value) === preset.pts && !o.value.includes("s")); cause.value = o ? o.value : "custom"; } else sync();
      if (preset.heroes) el.querySelectorAll("input[name=h]").forEach(c => { c.checked = preset.heroes.includes(c.value); });
      d.element.dispatchEvent(new Event("change"));
    },
    ok: { label: "Start", callback: (e, b) => { const heroes = picked(b); if (!heroes.length) return noneWarn();
      return { src: b.form.elements.src.value, pts: Number(b.form.elements.pts.value) || 1, scar: b.form.elements.cause.value === "4s",
        heroes, share: b.form.elements.share.checked }; } },
    rejectClose: false });
  if (!f?.heroes?.length) return;
  const src = SHADOW_SOURCES[f.src];
  if (!src.ref) {   // Misdeed: no test
    const lines = [];
    for (const id of f.heroes) { const a = game.actors.get(id); lines.push(`${esc(a.name)}: ${await addShadow(a, f.pts, { scar: f.scar })}`); }
    return ChatMessage.create({ speaker: { alias: "Shadow" }, whisper: f.share ? [] : gmIds(),
      content: `<h3>Misdeed — ${f.pts} Shadow${f.scar ? " + 1 Scar" : ""}</h3>${lines.join("<br>")}` });
  }
  return createGroup({ kind: "group", purpose: "shadow", ref: src.ref, bonus: 0, share: f.share,
    shadow: { source: src.label, points: f.pts }, rows: f.heroes.map(heroId => ({ heroId, res: null })) });
}

/** add Shadow points, flag Miserable when Shadow ≥ current Hope (Core p.137), count Eye Awareness. Returns a text. */
export async function addShadow(actor, n, { scar = false } = {}) {
  if (n <= 0) return "no Shadow";
  const sh = actor.system.resources.shadow;
  const newTemp = (sh.temporary?.value ?? 0) + n, scars = (sh.shadowScars?.value ?? 0) + (scar ? 1 : 0);
  await actor.update({ "system.resources.shadow.temporary.value": newTemp, ...(scar ? { "system.resources.shadow.shadowScars.value": scars } : {}) });
  const total = newTemp + scars;
  const hope = actor.system.resources.hope;
  let txt = `+${n} Shadow${scar ? " and 1 Shadow Scar" : ""} (now ${total})`;
  if (total >= hope.value && !actor.getMiserable()) { await actor.toggleStatusEffectById("miserable"); txt += " → <b>Miserable</b>"; }
  else if (total >= hope.value) txt += " (Miserable)";
  if (total >= hope.max) txt += " ⚠ Shadow ≥ max Hope: <b>Ill-favoured</b> on all rolls — a bout of madness looms";
  if (!game.combat?.started) await eyeAdd(n, `${actor.name} gained Shadow`);
  return txt;
}

/* ===================== Council (Core p.104-108) and Skill Endeavour (p.131-133) ===================== */
// Both are group cards whose rows can be rolled in Foundry, by the player, with physical dice or decided by the GM.
// Every success counts 1 + its icons towards the Resistance; each roll uses one attempt of the time limit.
export const ATTITUDE = { reluctant: { label: "Reluctant (−1d)", bonus: -1 }, open: { label: "Open", bonus: 0 }, friendly: { label: "Friendly (+1d)", bonus: 1 } };
export const COUNCIL_SKILLS = ["enhearten", "insight", "persuade", "riddle", "song"];
export const xTally = st => {
  const used = st.rows.filter(r => !r.intro);
  return { got: used.filter(r => r.res?.success).reduce((n, r) => n + 1 + (r.res.icons || 0), 0), used: used.length,
    open: used.filter(r => !r.res).length };
};
export const xInfo = st => st.council ?? st.endeavour;

/** preset (optional): { audience, goal, res: 3|6|9, att: reluctant|open|friendly, intro: 'skill:courtesy', ib, note, share } */
export async function council(preset = {}) {
  if (!game.user.isGM) return ui.notifications.warn("GM only.");
  const heroes = heroesOfCompany();
  const f = await DialogV2.prompt({ window: { title: "Council" },
    content: `${preset.note ? `<p style="background:#0001;padding:4px 6px;border-radius:4px">${preset.note}</p>` : ""}<div class="form-group"><label>Audience</label><input name="audience" value="${esc(preset.audience ?? "")}" placeholder="e.g. the Reeve of Archet"></div>
      <div class="form-group"><label>What the Company asks for</label><input name="goal" value="${esc(preset.goal ?? "")}" placeholder="e.g. two archers and the forest paths"></div>
      <div class="form-group"><label>Request (Resistance)</label><select name="res">
        ${[[3, "Reasonable"], [6, "Bold"], [9, "Outrageous"]].map(([v, l]) => `<option value="${v}"${v === (preset.res ?? 6) ? " selected" : ""}>${l} — ${v}</option>`).join("")}</select></div>
      <div class="form-group"><label>Audience attitude (every roll)</label><select name="att">${Object.entries(ATTITUDE).map(([k, v]) => `<option value="${k}"${k === (preset.att ?? "open") ? " selected" : ""}>${v.label}</option>`).join("")}</select></div>
      <div class="form-group"><label>Spokesperson</label><select name="spk">${heroes.map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join("")}</select></div>
      <div class="form-group"><label>Introduction with</label><select name="intro">
        ${[["skill:awe", "AWE — impress, reveal much about yourselves"], ["skill:courtesy", "COURTESY — polite request"], ["skill:riddle", "RIDDLE — learn much, reveal little"]]
          .map(([v, l]) => `<option value="${v}"${v === (preset.intro ?? "skill:courtesy") ? " selected" : ""}>${l}</option>`).join("")}</select></div>
      <div class="form-group"><label>Extra dice for the introduction</label><input type="number" name="ib" value="${preset.ib ?? 0}" min="-3" max="3"></div>
      <div class="form-group"><label>Show progress to players</label><input type="checkbox" name="share" checked></div>
      <p style="opacity:.75;font-size:.9em">Introduction: failure → 3 attempts; success → 4 + 1 per icon. Then the heroes speak and roll (Enhearten, Insight, Persuade, Riddle, Song…); good arguments may earn +1d or +2d.</p>`,
    ok: { label: "Start the council", callback: (e, b) => { const el = b.form.elements;
      return { audience: el.audience.value.trim() || "the audience", goal: el.goal.value.trim(), res: Number(el.res.value), att: el.att.value,
        spk: el.spk.value, intro: el.intro.value, ib: Number(el.ib.value) || 0, share: el.share.checked }; } },
    rejectClose: false });
  if (!f) return;
  const bonus = ATTITUDE[f.att].bonus;
  return createGroup({ kind: "group", purpose: "council", ref: f.intro, bonus, share: f.share,
    council: { audience: f.audience, goal: f.goal, resistance: f.res, attitude: f.att, stage: "intro", limit: null, introOk: null, outcome: null },
    rows: [{ heroId: f.spk, ref: f.intro, bonus: bonus + f.ib, intro: true, res: null }] });
}

export async function endeavour() {
  if (!game.user.isGM) return ui.notifications.warn("GM only.");
  const f = await DialogV2.prompt({ window: { title: "Skill endeavour" },
    content: `<div class="form-group"><label>Goal</label><input name="goal" placeholder="e.g. follow the tracks before the rain"></div>
      <div class="form-group"><label>Difficulty (Resistance)</label><select name="res">
        <option value="3">Simple — 3</option><option value="6" selected>Laborious — 6</option><option value="9">Daunting — 9</option></select></div>
      <div class="form-group"><label>Time (attempts for the whole group)</label><select name="lim">
        <option value="3">Not enough time — 3</option><option value="4" selected>Short — 4</option><option value="5">Enough — 5</option>
        <option value="6">Plenty — 6</option><option value="8">Plenty — 8</option><option value="0">No time limit</option></select></div>
      <div class="form-group"><label>Show progress to players</label><input type="checkbox" name="share" checked></div>
      <p style="opacity:.75;font-size:.9em">Heroes may use different Skills, or the same one again. Each success counts 1 + 1 per icon. Failed rolls can cost something (Core p.133).</p>`,
    ok: { label: "Start", callback: (e, b) => { const el = b.form.elements;
      return { goal: el.goal.value.trim() || "the task", res: Number(el.res.value), lim: Number(el.lim.value), share: el.share.checked }; } },
    rejectClose: false });
  if (!f) return;
  const msg = await createGroup({ kind: "group", purpose: "endeavour", ref: "skill:explore", bonus: 0, share: f.share,
    endeavour: { goal: f.goal, resistance: f.res, limit: f.lim || null, outcome: null }, rows: [] });
  return addExtendedRolls(msg);
}

/** GM picks heroes + skill (+ dice) → new rows; one attempt each */
export async function addExtendedRolls(msg) {
  const st = msg.flags[MOD], x = xInfo(st), t = xTally(st);
  if (x.outcome) return ui.notifications.info("This one is already over.");
  if (st.purpose === "council" && x.stage === "intro") return ui.notifications.warn("Resolve the Introduction roll first.");
  const left = x.limit ? x.limit - t.used : Infinity;
  if (left <= 0) return ui.notifications.warn("No attempts left.");
  const council = st.purpose === "council", att = council ? ATTITUDE[x.attitude] : null;
  const opts = ROLL_OPTS(), first = council ? COUNCIL_SKILLS.map(k => `skill:${k}`) : [];
  const sorted = [...opts.filter(o => first.includes(o[0])), ...opts.filter(o => !first.includes(o[0]))];
  const f = await DialogV2.prompt({ window: { title: council ? `Council: ${x.audience}` : `Endeavour: ${x.goal}` },
    content: `<p>Successes <b>${t.got}/${x.resistance}</b> · attempts ${t.used}/${x.limit ?? "∞"}${x.limit ? ` — ${left} left, one per hero ticked` : ""}</p>
      <div class="form-group"><label>Skill</label><select name="ref">${optionsHtml(sorted, council ? "skill:persuade" : "skill:explore")}</select></div>
      <div class="form-group"><label>Bonus / penalty dice</label><input type="number" name="bonus" value="${att?.bonus ?? 0}" min="-3" max="3"></div>
      ${council ? `<p style="opacity:.75;font-size:.9em">Includes the audience: ${att.label}. Add +1d/+2d for a speech that touches what they care about.</p>` : ""}
      ${heroPicker(heroesOfCompany(), "Who acts")}`,
    render: (e, d) => wirePicker(d, left),
    ok: { label: "Add", callback: (e, b) => { const heroes = picked(b); if (!heroes.length) return noneWarn();
      if (heroes.length > left) { ui.notifications.warn(`Only ${left} attempt(s) left.`); return null; }
      return { ref: b.form.elements.ref.value, bonus: Number(b.form.elements.bonus.value) || 0, heroes }; } },
    rejectClose: false });
  if (!f) return;
  return withLock(msg.id, async () => {
    const m = game.messages.get(msg.id), s2 = foundry.utils.deepClone(m.flags[MOD]);
    for (const heroId of f.heroes) s2.rows.push({ heroId, ref: f.ref, bonus: f.bonus, res: null });
    await m.update({ content: groupCard(s2), [`flags.${MOD}`]: s2 });
  });
}

/** after row i resolved: introduction sets the time limit; success or running out of time ends it */
export async function advanceExtended(st, i) {
  const x = xInfo(st), r = st.rows[i];
  if (r.intro) {
    x.introOk = r.res.success;
    x.limit = r.res.success ? 4 + (r.res.icons || 0) : 3;
    x.stage = "talk";
    r.res.note = `Time limit: <b>${x.limit}</b> attempts`;
    return;
  }
  const t = xTally(st);
  if (t.got >= x.resistance || (x.limit && t.used >= x.limit && !t.open)) finishExtended(st);
}
export function finishExtended(st, stopped = false) {
  const x = xInfo(st), t = xTally(st);
  st.rows = st.rows.filter(r => r.res || r.intro);   // drop rows nobody rolled
  if (t.got >= x.resistance) x.outcome = "✅ <b>Success</b> — " + (st.purpose === "council" ? "they get what they asked for." : "the goal is achieved.");
  else if (st.purpose === "council") {
    x.outcome = t.got === 0 || x.introOk === false
      ? "💀 <b>Disaster</b> — the Company is now seen as a threat (Core p.108): refused, maybe imprisoned or attacked."
      : "❌ <b>Failure</b> — refused. With the Loremaster's approval the heroes may instead get it <b>at a price</b> (less than asked, a new enemy…).";
  } else x.outcome = `❌ <b>Failure</b> — ${stopped ? "the Company gives up" : "time runs out"}; the Loremaster decides what happens (Core p.133).`;
  x.stage = "done";
}
export function extendedCard(st, rows, allButtons) {
  const x = xInfo(st), t = xTally(st), council = st.purpose === "council";
  const head = council ? `<h3>Council — ${esc(x.audience)}</h3><p style="opacity:.8">${x.goal ? `Asks: ${esc(x.goal)} · ` : ""}Resistance ${x.resistance} · ${ATTITUDE[x.attitude].label}</p>`
    : `<h3>Skill endeavour</h3><p style="opacity:.8">${esc(x.goal)} · Resistance ${x.resistance}</p>`;
  const pct = Math.min(100, Math.round(100 * t.got / x.resistance));
  const bar = `<div style="display:flex;justify-content:space-between"><b>Successes ${t.got}/${x.resistance}</b><b>Attempts ${t.used}/${x.limit ?? (council ? "?" : "∞")}</b></div>
    <div style="height:6px;background:#0002;border-radius:3px;margin:2px 0 6px"><div style="height:6px;width:${pct}%;background:#3a7d44;border-radius:3px"></div></div>`;
  const left = x.limit ? x.limit - t.used : 1;
  const actions = x.outcome ? `<hr><p>${x.outcome}</p>` : (council && x.stage === "intro") ? `<p style="opacity:.8">First the spokesperson introduces the Company.</p>`
    : `<div style="display:flex;gap:4px;margin-top:4px">${left > 0 ? `<button type="button" data-th="x-add">➕ Add rolls</button>` : ""}<button type="button" data-th="x-stop">⏹ End here</button></div>`;
  return `<div class="th-card">${head}${bar}<table style="width:100%">${rows}</table>${x.outcome ? "" : allButtons}${actions}
    <div class="th-row-buttons" style="text-align:right;margin-top:4px"><button type="button" data-th="x-window" title="Open in a window that stays in view" style="width:auto;padding:0 6px">⧉ window</button></div></div>`;
}

/* ===================== Arrival (Core p.111) ===================== */
export async function arrivalRolls(name, heroIds) {
  const ids = heroIds?.length ? heroIds : travellers().map(a => a.id);
  if (!ids.length) return;
  return createGroup({ kind: "group", purpose: "arrival", ref: "skill:travel", bonus: 0, share: true, arrival: { name },
    rows: ids.map(heroId => ({ heroId, res: null })) });
}

/* ===================== Treasure hoard (Core p.158-160) ===================== */
export const HOARDS = { lesser: { label: "Lesser — a Troll's loot, Goblin plunder, bandits' hoard", sd: 1, feat: 2 },
  greater: { label: "Greater — an old hoard, a Dwarf-hoard", sd: 2, feat: 4 },
  marvellous: { label: "Marvellous — ancient hoard, Dwarven city, Dragon-hoard", sd: 3, feat: 6 } };
export const MAGIC = d => d <= 3 ? { name: "Marvellous Artefact", what: "1 Blessing", greed: 1 } : d <= 5 ? { name: "Wondrous Item", what: "2 Blessings", greed: 2 } : { name: "Famous Weapon or Armour", what: "superior make", greed: 3 };
export const STANDARDS = [[0, "Frugal"], [30, "Common"], [90, "Prosperous"], [180, "Rich"]];

export async function hoard() {
  if (!game.user.isGM) return ui.notifications.warn("GM only.");
  const f = await DialogV2.prompt({ window: { title: "Treasure hoard" },
    content: `<div class="form-group"><label>Hoard</label><select name="type">${Object.entries(HOARDS).map(([k, v]) => `<option value="${k}">${v.label}</option>`).join("")}</select></div>
      ${heroPicker(heroesOfCompany(), "Heroes sharing it")}
      <div class="form-group"><label>Show the card to players</label><input type="checkbox" name="share" checked></div>
      <p style="opacity:.75;font-size:.9em">Value = Success dice × number of heroes, in Treasure points (silver, gold, gems). Then Feat dice: every ᚱ or 👁 is a magical item; on 👁 it is tainted (Greed).</p>`,
    render: (e, d) => wirePicker(d),
    ok: { label: "Open the hoard", callback: (e, b) => { const heroes = picked(b); if (!heroes.length) return noneWarn();
      return { type: b.form.elements.type.value, heroes, share: b.form.elements.share.checked }; } },
    rejectClose: false });
  if (!f) return;
  const st = { kind: "hoard", type: f.type, heroes: f.heroes, share: f.share, value: null, finds: null, split: null };
  return ChatMessage.create({ speaker: { alias: "Treasure" }, whisper: f.share ? [] : gmIds(), content: hoardCard(st), flags: { [MOD]: st } });
}
export function hoardCard(st) {
  const h = HOARDS[st.type], n = st.heroes.length;
  const btn = (a, l) => `<button type="button" data-th="${a}">${l}</button>`;
  const row = (...b) => `<div class="th-row-buttons" style="display:flex;gap:4px;flex-wrap:wrap">${b.join("")}</div>`;
  let out = `<div class="th-card"><h3>Treasure — ${st.type} hoard</h3><p style="opacity:.8">${n} hero${n > 1 ? "es" : ""} share it · Core p.158</p>`;
  out += `<p><b>1. Value</b> — ${h.sd} Success di${h.sd > 1 ? "ce" : "e"} × ${n}</p>`;
  out += st.value ? `<p>${st.value.dice.join(" + ")} = ${st.value.sum} × ${n} = <b>${st.value.total} Treasure</b> <span style="opacity:.7;font-size:.85em">(${esc(st.value.how)})</span></p>`
    : row(btn("h-val-roll", `🎲 Roll ${h.sd}d6`), btn("h-val-phys", "✋ Physical dice"));
  out += `<p><b>2. Magical treasure</b> — ${h.feat} Feat dice; each ᚱ or 👁 is a find</p>`;
  if (!st.finds) out += row(btn("h-mag-roll", `🎲 Roll ${h.feat} Feat dice`), btn("h-mag-phys", "✋ Physical dice"));
  else {
    out += `<p>Feat: ${st.finds.faces.map(featLabel).join(" ")} → <b>${st.finds.items.length ? `${st.finds.items.length} find${st.finds.items.length > 1 ? "s" : ""}` : "nothing magical"}</b></p>`;
    st.finds.items.forEach((it, i) => {
      if (!it.die) { out += `<p>Find ${i + 1} (${featLabel(it.on)}): roll a Success die for its nature</p>` + row(btn(`h-find-roll" data-row="${i}`, "🎲 Roll"), btn(`h-find-phys" data-row="${i}`, "✋ Enter")); return; }
      const m = MAGIC(it.die);
      out += `<p>Find ${i + 1}: <b>${m.name}</b> (${m.what}, die ${it.die})${it.on === 11 ? ` — 👁 <b>tainted</b>: whoever takes it gains ${m.greed} Shadow (Greed)` : ""}</p>`
        + (it.on === 11 ? row(btn(`h-greed" data-row="${i}`, `⚖ Greed test (${m.greed})`)) : "");
    });
    if (st.finds.items.length) out += `<p style="opacity:.75;font-size:.85em">Pick the actual item from your Treasure Index (Core p.160) or invent one; the heroes agree who keeps it and add it to that hero's gear.</p>`;
  }
  out += `<p><b>3. Share out</b></p>`;
  out += st.split ? `<p>${st.split.list.map(x => `${esc(game.actors.get(x.id)?.name ?? "?")}: +${x.n} → ${x.after}${x.std ? ` <b>(${x.std})</b>` : ""}`).join("<br>")}${st.split.hidden ? `<br>Left hidden: ${st.split.hidden}` : ""}</p>`
    : st.value ? row(btn("h-split", "💰 Share out")) : `<p style="opacity:.6">after the value is known</p>`;
  out += `<p style="opacity:.7;font-size:.8em">Carried treasure: 1 Load per Treasure point (or hide it and come back later). Spent mainly in the Fellowship Phase; it raises the Standard of Living at 30 / 90 / 180.</p></div>`;
  return out;
}
export async function hoardAction(message, action, row) {
  const cur = () => foundry.utils.deepClone(game.messages.get(message.id).flags[MOD]);
  let st = cur();
  const h = HOARDS[st.type];
  const ask = (title, label, ph) => DialogV2.prompt({ window: { title }, content: `<div class="form-group"><label>${label}</label><input name="v" placeholder="${ph}" autofocus></div>`,
    ok: { callback: (e, b) => b.form.elements.v.value }, rejectClose: false });
  const show = async roll => { try { await game.dice3d?.showForRoll(roll, game.user, true); } catch {} };
  let change = null;
  if (action === "h-val-roll" || action === "h-val-phys") {
    let dice, how;
    if (action === "h-val-roll") { const r = await new Roll(`${h.sd}d6`).evaluate(); await show(r); dice = r.dice[0].results.map(x => x.result); how = "rolled in Foundry"; }
    else { const v = await ask("Hoard value", `${h.sd} Success di${h.sd > 1 ? "ce" : "e"} (e.g. 4 2)`, "4 2"); if (v == null) return;
      dice = (String(v).match(/[1-6]/g) ?? []).map(Number).slice(0, h.sd); if (dice.length !== h.sd) return ui.notifications.warn(`Enter ${h.sd} dice (1–6).`); how = "physical dice"; }
    const sum = dice.reduce((a, b) => a + b, 0);
    change = s => { if (!s.value) s.value = { dice, sum, total: sum * s.heroes.length, how }; };
  }
  if (action === "h-mag-roll" || action === "h-mag-phys") {
    let faces;
    if (action === "h-mag-roll") { const r = await new Roll(`${h.feat}d12`).evaluate(); await show(r); faces = r.dice[0].results.map(x => x.result); }
    else { const v = await ask("Magical treasure", `${h.feat} Feat dice: numbers, G = Gandalf rune, E = Eye`, "3 G 7 E"); if (v == null) return;
      faces = (String(v).toUpperCase().match(/10|[1-9]|G|E/g) ?? []).map(x => x === "G" ? 12 : x === "E" ? 11 : Number(x)).slice(0, h.feat);
      if (faces.length !== h.feat) return ui.notifications.warn(`Enter ${h.feat} Feat dice.`); }
    change = s => { if (!s.finds) s.finds = { faces, items: faces.filter(x => x >= 11).map(on => ({ on, die: null })) }; };
  }
  if (action === "h-find-roll" || action === "h-find-phys") {
    let die;
    if (action === "h-find-roll") { const r = await new Roll("1d6").evaluate(); await show(r); die = r.total; }
    else { const v = await ask("Nature of the find", "Success die (1–6)", "5"); die = Number(String(v ?? "").match(/[1-6]/)?.[0]); if (!die) return; }
    change = s => { if (!s.finds.items[row].die) s.finds.items[row].die = die; };
  }
  if (action === "h-greed") {
    const it = st.finds.items[row];
    return shadowTest({ src: "greed", pts: MAGIC(it.die).greed });
  }
  if (action === "h-split") {
    if (st.split) return;
    const total = st.value.total, n = st.heroes.length, base = Math.floor(total / n);
    const f = await DialogV2.prompt({ window: { title: `Share out ${total} Treasure` },
      content: `<p>Split as the players agree (an even share is filled in). Points not given out are left hidden.</p>` +
        st.heroes.map((id, i) => { const a = game.actors.get(id); return `<div class="form-group"><label>${esc(a?.name)} (has ${a?.system.treasure?.value ?? 0})</label>
          <input type="number" name="${id}" value="${base + (i < total - base * n ? 1 : 0)}" min="0"></div>`; }).join(""),
      ok: { label: "Give", callback: (e, b) => Object.fromEntries(st.heroes.map(id => [id, Math.max(0, Number(b.form.elements[id].value) || 0)])) },
      rejectClose: false });
    if (!f) return;
    const given = Object.values(f).reduce((a, b) => a + b, 0);
    if (given > total) return ui.notifications.warn(`That is ${given}, more than ${total}.`);
    const split = [];
    for (const id of st.heroes) {
      const a = game.actors.get(id); if (!a || !f[id]) continue;
      const before = a.system.treasure?.value ?? 0, after = before + f[id];
      await a.update({ "system.treasure.value": after });
      const up = STANDARDS.filter(([t]) => before < t && after >= t).at(-1);
      split.push({ id, n: f[id], after, std: up ? `reaches ${up[1]}` : null });
    }
    change = s => { if (!s.split) s.split = { list: split, hidden: total - given }; };
  }
  if (!change) return;
  return withLock(message.id, async () => {
    const m = game.messages.get(message.id), s2 = foundry.utils.deepClone(m.flags[MOD]);
    change(s2);
    await m.update({ content: hoardCard(s2), [`flags.${MOD}`]: s2 });
  });
}

/* ===================== Journey: marching test + events ===================== */
export const EVENTS = [
  { name: "Terrible Misfortune", fail: "the target is <b>Wounded</b>", fat: 3 },
  { name: "Despair", fail: "<b>everyone</b> gains 1 Shadow (Dread)", fat: 2 },
  { name: "Ill Choices", fail: "the target gains 1 Shadow (Dread)", fat: 2 },
  { name: "Mishap", fail: "+1 day to the journey, the target gains +1 Fatigue", fat: 2 },
  { name: "Short Cut", ok: "the journey is 1 day shorter", fat: 1 },
  { name: "Chance-meeting", ok: "no Fatigue is gained; improvise a helpful encounter", fat: 1 },
  { name: "Joyful Sight", ok: "everyone regains 1 Hope", fat: 0 }
];
export const ROLES = { scout: { role: "Scout", ref: "skill:explore", key: "scouts" }, lookout: { role: "Look-out", ref: "skill:awareness", key: "lookouts" },
  hunter: { role: "Hunter", ref: "skill:hunting", key: "hunters" } };
export const currentLogId = (c = community()) => c?.getFlag(MOD, "currentJourney") ?? c?.flags?.world?.currentJourney ?? null;
export const currentLog = () => game.items.get(currentLogId());
export const jflag = log => log?.getFlag(MOD, "journey") ?? log?.flags?.world?.journey ?? null;

export async function marchingTest() {
  if (!game.user.isGM) return ui.notifications.warn("GM only.");
  const c = community(), log = currentLog();
  const guide = game.actors.get(c?.system.travel?.guide?.id);
  if (!guide) return ui.notifications.warn("Assign a Guide in the Community's Travel tab.");
  if (!log) return ui.notifications.warn("No journey in progress — run Journey start first.");
  const j = jflag(log) ?? {};
  return createGroup({ kind: "group", purpose: "march", ref: "skill:travel", bonus: 0, share: false,
    march: { name: log.name, logId: log.id, season: log.system.log.season.value, left: j.left ?? j.hexes },
    rows: [{ heroId: guide.id, res: null }] });
}

export async function finishMarch(msg, st) {
  const r = st.rows[0].res, log = game.items.get(st.march.logId);
  const near = st.march.season <= 2 ? 2 : 1;
  const hexes = r.success ? 3 + (r.icons ?? 0) : near;
  const left = Math.max(0, (st.march.left ?? 0) - hexes);
  if (log) await log.setFlag(MOD, "journey", { ...(jflag(log) ?? {}), left });
  let moved = "";
  for (const fn of journeyHooks.marched) { try { moved = (await fn(log, hexes, left)) || moved; } catch (e) { console.error(MOD, e); } }
  const out = left <= 0
    ? `<p>🏁 <b>${hexes} hexes</b> — the Company reaches its destination with no further event. Run <b>Journey end</b>.</p>`
    : `<p>➡ Event in <b>${hexes} hex${hexes > 1 ? "es" : ""}</b>. ${moved || "Move the Company token there;"} <b>${left}</b> hex${left > 1 ? "es" : ""} left after it.</p>
       <button type="button" data-th="to-event">⚡ Roll the journey event</button>`;
  return out;
}

/** extension points used by the hex map: marched(log, hexes, left) → text; currentHex() → {region, terrain, name} | null */
export const journeyHooks = { marched: [], currentHex: null };

export async function journeyEvent() {
  if (!game.user.isGM) return ui.notifications.warn("Only the GM can run journey events.");
  const c = community();
  if (!c) return ui.notifications.error("No Community actor found.");
  const hex = currentLog() ? journeyHooks.currentHex?.() : null;
  const f = hex?.region ? { region: hex.region, terrain: hex.terrain ?? "open", apply: true, share: false, fromMap: hex.name || true } : await DialogV2.prompt({
    window: { title: "Journey event" },
    content: `
      <div class="form-group"><label>Region of this hex</label><select name="region">
        <option value="border">Border Land (green) — favoured</option><option value="wild" selected>Wild Land (yellow)</option>
        <option value="dark">Dark Land (orange) — ill-favoured</option></select></div>
      <div class="form-group"><label>Terrain</label><select name="terrain">
        <option value="road">On a road (+1d)</option><option value="open" selected>Open land</option>
        <option value="hard">Hard terrain: hills, woods, marsh (−1d)</option></select></div>
      <div class="form-group"><label>Apply Fatigue and consequences</label><input type="checkbox" name="apply" checked></div>
      <div class="form-group"><label>Show the outcome to players</label><input type="checkbox" name="share"></div>`,
    ok: { label: "Roll event", callback: (e, b) => { const el = b.form.elements;
      return { region: el.region.value, terrain: el.terrain.value, apply: el.apply.checked, share: el.share.checked }; } },
    rejectClose: false
  });
  if (!f) return;
  await game.settings.set(MOD, "huntRegion", f.region);
  const tv = (await new Roll("1d6").evaluate()).total;
  const R = tv <= 2 ? ROLES.scout : tv <= 4 ? ROLES.lookout : ROLES.hunter;
  const candidates = (c.system.travel?.[R.key] ?? []).map(m => game.actors.get(m.id)).filter(Boolean);
  const faces = (await new Roll(`${f.region === "wild" ? 1 : 2}d12`).evaluate()).dice[0].results.map(r => r.result);
  const rank = x => x === 11 ? 0 : x === 12 ? 11 : x;
  const v = f.region === "border" ? Math.max(...faces.map(rank)) : f.region === "dark" ? Math.min(...faces.map(rank)) : rank(faces[0]);
  const idx = v === 0 ? 0 : v === 1 ? 1 : v <= 3 ? 2 : v <= 7 ? 3 : v <= 9 ? 4 : v === 10 ? 5 : 6;
  let hero = candidates[0] ?? null;
  if (candidates.length > 1) {
    const id = await DialogV2.prompt({ window: { title: `${EVENTS[idx].name}: which ${R.role} faces it?` },
      content: `<select name="who">${candidates.map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join("")}</select>`,
      ok: { callback: (e, b) => b.form.elements.who.value }, rejectClose: false });
    hero = game.actors.get(id) ?? hero;
  }
  const bonus = f.terrain === "road" ? 1 : f.terrain === "hard" ? -1 : 0;
  const info = hero ? statOf(hero, R.ref) : { rank: 0, tn: "?" };
  const state = { kind: "journey", idx, tv, faces, region: f.region, fromMap: f.fromMap ?? null, role: R.role, ref: R.ref, heroId: hero?.id ?? null,
    bonus, tn: info.tn, rank: info.rank, apply: f.apply, share: f.share, logId: currentLogId(c), resolved: false };
  await ChatMessage.create({ speaker: { alias: "Journey" }, whisper: gmIds(), content: eventCard(state), flags: { [MOD]: state } });
}

export function eventCard(s, resultHtml = "") {
  const ev = EVENTS[s.idx], hero = game.actors.get(s.heroId);
  const label = x => x === 11 ? "👁 Eye" : x === 12 ? "ᚱ Gandalf" : String(x);
  const region = { border: "Border Land (favoured)", wild: "Wild Land", dark: "Dark Land (ill-favoured)" }[s.region];
  const dice = s.bonus > 0 ? " +1d (road)" : s.bonus < 0 ? " −1d (hard terrain)" : "";
  const buttons = s.resolved ? "" : s.pending ? `<p><i>⏳ Waiting for the player's roll…</i></p>` : `<div class="th-buttons" style="display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-top:6px">
      <button type="button" data-th="gm-roll">🎲 Roll here</button><button type="button" data-th="ask">📨 Ask the player</button>
      <button type="button" data-th="physical">✋ Physical dice</button><button type="button" data-th="manual">⚖ Decide</button></div>`;
  const banner = { 0: ["☠", "#4a0d0d"], 1: ["🌑", "#2b1d3a"], 2: ["⚠", "#5a3a12"], 3: ["🪨", "#5a4a2a"], 4: ["🧭", "#2f5d3a"], 5: ["🤝", "#2f4d6a"], 6: ["🌅", "#7a5a12"] }[s.idx] ?? ["✦", "#444"];
  return `<div class="th-card"><div class="tk-ev-banner" style="background:linear-gradient(90deg, ${banner[1]}, ${banner[1]}cc 70%, transparent);color:#f2e6c8;padding:6px 10px;margin:-2px -2px 6px;border-radius:4px;font-family:Amiri,serif;font-size:1.5em">${banner[0]} ${ev.name}</div>
    <p><b>${s.role}</b> (d6 = ${s.tv}) → <b>${esc(hero?.name ?? "nobody in this role!")}</b> rolls <b>${refLabel(s.ref).toUpperCase()}</b>
       ${s.rank}d vs <b>TN ${s.tn}</b>${dice}</p>
    <p>${ev.fail ? `If it fails: ${ev.fail}` : `If it succeeds: ${ev.ok}`}. Fatigue ${ev.fat}${ev.name === "Chance-meeting" ? " (none on success)" : ""}.</p>
    <p style="opacity:.7">${region}${s.fromMap ? ` (from the hex map${typeof s.fromMap === "string" ? `: ${esc(s.fromMap)}` : ""})` : ""}; Feat ${s.faces.map(label).join(" / ")}</p>${buttons}${resultHtml}</div>`;
}

export function resolveEvent(msg, res) { return withLock(msg.id, () => _resolveEvent(game.messages.get(msg.id), res)); }
export async function _resolveEvent(msg, res) {
  const s = msg?.flags?.[MOD];
  if (!s || s.resolved) return;
  const success = res.success, how = res.how;
  const ev = EVENTS[s.idx], hero = game.actors.get(s.heroId), c = community();
  const party = c ? travellers(c) : [];
  const out = [];
  let fatigue = ev.fat, extraDay = 0;
  if (ev.name === "Chance-meeting" && success) fatigue = 0;
  if (ev.name === "Mishap" && !success) extraDay = 1;
  if (ev.name === "Short Cut" && success) extraDay = -1;
  if (s.apply) {
    if (fatigue) { await bulkAdd(party, "system.resources.travelLoad.value", fatigue); out.push(`+${fatigue} Fatigue to everyone`); }
    if (!success) {
      if (ev.name === "Mishap" && hero) { await bulkAdd([hero], "system.resources.travelLoad.value", 1); out.push(`+1 Fatigue more to ${esc(hero.name)}, +1 day`); }
      if (ev.name === "Ill Choices" && hero) out.push(`${esc(hero.name)}: ${await addShadow(hero, 1)}`);
      if (ev.name === "Despair") for (const a of party) out.push(`${esc(a.name)}: ${await addShadow(a, 1)}`);
      if (ev.name === "Terrible Misfortune" && hero) out.push(`⚠ ${esc(hero.name)} is <b>Wounded</b>: mark it and roll the injury (Core p.97)`);
    } else {
      if (ev.name === "Joyful Sight") { await bulkAdd(party, "system.resources.hope.value", 1, "system.resources.hope.max"); out.push("+1 Hope to everyone"); }
      if (ev.name === "Short Cut") out.push("−1 day");
    }
  }
  const log = game.items.get(s.logId);
  if (log) {
    const d = log.system.toObject();
    d.events.push({ target: `${s.role}: ${hero?.name ?? "?"}`, type: s.idx + 1, result: success ? "Success" : "Failure",
      regionType: { border: 1, wild: 2, dark: 3 }[s.region] });
    if (s.apply && fatigue) d.company.forEach(x => x.fatigue += fatigue);
    if (s.apply && !success && ev.name === "Mishap" && hero) { const x = d.company.find(x => x.name === hero.name); if (x) x.fatigue += 1; }
    const j = jflag(log) ?? {};
    await log.update({ "system.events": d.events, "system.company": d.company, "flags.world.journey.extraDays": (j.extraDays ?? 0) + extraDay });
  }
  const verdict = success ? "✅ <b>Success</b>" : "❌ <b>Failure</b>";
  const html = `<hr><p>${verdict} — ${esc(how)}</p>${out.length ? `<p><b>Applied:</b> ${out.join("; ")}</p>` : ""}${log ? `<p style="opacity:.7">📜 Logged in ${esc(log.name)}</p>` : ""}`;
  await msg.update({ content: eventCard({ ...s, resolved: true }, html), [`flags.${MOD}.resolved`]: true, [`flags.${MOD}.pending`]: false });
  if (s.share) await ChatMessage.create({ speaker: { alias: "Journey" },
    content: `<h3>${ev.name}</h3><p>${esc(hero?.name ?? "The Company")}: ${verdict}</p>${out.length ? `<p>${out.filter(x => !x.includes("⚠")).join("; ")}</p>` : ""}` });
}

/* ===================== resolution of group rows ===================== */
// Updates to one card are serialised: results can arrive at the same time (GM click + player socket),
// and each update rewrites the card's whole state, so concurrent writes would lose a row.
export const locks = new Map();
export function withLock(id, fn) {
  const run = (locks.get(id) ?? Promise.resolve()).then(fn, fn);
  locks.set(id, run.catch(() => {}));
  return run;
}
export function resolveRow(msg, i, res) { return withLock(msg.id, () => _resolveRow(game.messages.get(msg.id), i, res)); }
export async function _resolveRow(msg, i, res) {
  const st = foundry.utils.deepClone(msg?.flags?.[MOD]);
  if (!st || st.kind !== "group" || st.rows[i]?.res) return;
  st.rows[i].res = { success: !!res.success, icons: res.success ? (res.icons ?? 0) : 0, how: res.how, ...(res.dice ? { dice: res.dice } : {}) };
  st.rows[i].pending = false;
  const a = game.actors.get(st.rows[i].heroId);
  if (st.purpose === "shadow" && a) {
    const reduce = st.rows[i].res.success ? 1 + st.rows[i].res.icons : 0;
    st.rows[i].res.note = await addShadow(a, Math.max(0, st.shadow.points - reduce));
  }
  if (st.purpose === "arrival" && a && st.rows[i].res.success) {
    const fat = a.system.resources.travelLoad?.value ?? 0, after = Math.max(0, fat - 1 - st.rows[i].res.icons);
    if (after !== fat) await a.update({ "system.resources.travelLoad.value": after });
    st.rows[i].res.note = `Fatigue ${fat} → ${after}`;
  }
  if (st.purpose === "council" || st.purpose === "endeavour") {
    await advanceExtended(st, i);
    await msg.update({ content: groupCard(st), [`flags.${MOD}`]: st });
    Hooks.callAll(`${MOD}.rowResolved`, game.messages.get(msg.id), st, i);
    return;
  }
  const done = st.rows.every(r => r.res);
  if (done) {
    if (st.purpose === "march") st.summary = await finishMarch(msg, st);
    else {
      const ok = st.rows.filter(r => r.res.success).length;
      st.summary = `<hr><p><b>${ok}/${st.rows.length} succeeded</b>${st.rows.some(r => r.res.icons) ? `, icons: ${st.rows.reduce((n, r) => n + (r.res.icons || 0), 0)}` : ""}.</p>`;
      if (st.share) await ChatMessage.create({ speaker: { alias: st.purpose === "shadow" ? "Shadow" : "Roll" },
        content: `<h3>${st.purpose === "shadow" ? `Shadow — ${esc(st.shadow.source)}` : st.purpose === "arrival" ? "Arrival — TRAVEL" : `${refLabel(st.ref)} roll`}</h3>` +
          st.rows.map(r => `${esc(game.actors.get(r.heroId)?.name)}: ${r.res.success ? "✅" : "❌"}${r.res.note ? ` — ${r.res.note.replace(/⚠.*$/, "")}` : ""}`).join("<br>") });
    }
  }
  await msg.update({ content: groupCard(st), [`flags.${MOD}`]: st });
  Hooks.callAll(`${MOD}.rowResolved`, game.messages.get(msg.id), st, i);
}

export async function askPlayer(msg, i) {
  const st = msg.flags[MOD];
  const isGroup = st.kind === "group";
  const heroId = isGroup ? st.rows[i].heroId : st.heroId;
  const actor = game.actors.get(heroId);
  const owners = game.users.filter(u => !u.isGM && actor?.testUserPermission(u, "OWNER")).map(u => u.id);
  if (!owners.length) ui.notifications.warn(`${actor?.name ?? "Hero"} has no player owner — the request goes to the GM only.`);
  const ref = isGroup ? rowRef(st, st.rows[i]) : st.ref, bonus = isGroup ? rowBonus(st, st.rows[i]) : (st.bonus ?? 0);
  const dice = bonus > 0 ? ` (+${bonus}d)` : bonus < 0 ? ` (${bonus}d)` : "";
  await ChatMessage.create({ speaker: { alias: "Loremaster" }, whisper: [...owners, ...gmIds()],
    content: `<div class="th-card"><p><b>${esc(actor.name)}</b>, roll <b>${refLabel(ref).toUpperCase()}</b>${dice}.</p>
      <button type="button" data-th="player-roll">🎲 Roll ${esc(refLabel(ref))}</button></div>`,
    flags: { [MOD]: { kind: "request", srcMsgId: msg.id, row: isGroup ? i : null, heroId, ref, bonus, resolved: false } } });
  await withLock(msg.id, async () => {
    const cur = game.messages.get(msg.id), s2 = foundry.utils.deepClone(cur.flags[MOD]);
    if (isGroup) { if (s2.rows[i].res) return; s2.rows[i].pending = true; await cur.update({ content: groupCard(s2), [`flags.${MOD}`]: s2 }); }
    else if (!s2.resolved) await cur.update({ content: eventCard({ ...s2, pending: true }), [`flags.${MOD}.pending`]: true });
  });
}

export async function deliverResult(data) {
  const msg = game.messages.get(data.srcMsgId);
  if (!msg) return;
  if (msg.flags?.[MOD]?.kind === "group") await resolveRow(msg, data.row, data.res);
  else await resolveEvent(msg, data.res);
  const req = game.messages.get(data.requestMsgId);
  if (req) await req.update({ content: `<div class="th-card"><p>${esc(req.flags[MOD].heroId ? game.actors.get(req.flags[MOD].heroId)?.name : "")}: ${data.res.success ? "✅ success" : "❌ failure"} (${esc(data.res.how)})</p></div>`,
    [`flags.${MOD}.resolved`]: true });
}

/* ===================== Eye Awareness ===================== */
export const huntThreshold = () => ({ border: 18, wild: 16, dark: 14 }[S("huntRegion")] ?? 16) + (Number(S("huntModifier")) || 0);
export async function eyeAdd(n, why) {
  if (!S("eyeEnabled") || !n || !isMainGM()) return;
  const c = community(); if (!c) return;
  const before = c.system.eyeAwareness?.value ?? 0, after = before + n, th = huntThreshold();
  await c.update({ "system.eyeAwareness.value": after });
  const alarm = after >= th && before < th;
  await ChatMessage.create({ speaker: { alias: "Eye of Mordor" }, whisper: gmIds(),
    content: `<p>👁 Eye Awareness <b>${before} → ${after}</b> / Hunt threshold ${th} — ${esc(why)}</p>${alarm ? "<h3>⚠ The Company is revealed — introduce a Revelation episode (Core p.172), then reset Eye Awareness to its starting value.</h3>" : ""}` });
}
export function startingEye() {
  const heroes = members();
  let base = 0; const why = [];
  for (const a of heroes) {
    const cul = String(a.system.biography?.culture?.value ?? "").toLowerCase();
    const v = /high.?elves|rivendell/.test(cul) ? 3 : /elves|elf|ranger|d[uú]nedain/.test(cul) ? 2 : /dwar/.test(cul) ? 1 : 0;
    if (v > base) base = v;
  }
  why.push(`company composition ${base}`);
  const brave = heroes.filter(a => (a.system.stature?.valour?.value ?? 0) >= 4).length;
  if (brave) why.push(`${brave} hero${brave > 1 ? "es" : ""} with Valour 4+`);
  return { value: base + brave, why: why.join(", ") };
}
export async function eyePanel() {
  if (!game.user.isGM) return;
  const c = community(); if (!c) return ui.notifications.error("No Community actor found.");
  const st = startingEye(), cur = c.system.eyeAwareness?.value ?? 0;
  const f = await DialogV2.prompt({ window: { title: "Eye of Mordor" },
    content: `<p>Current Eye Awareness: <b>${cur}</b> · Hunt threshold <b>${huntThreshold()}</b> · tracking ${S("eyeEnabled") ? "<b>on</b>" : "off"}</p>
      <p>Starting value for this Adventuring Phase: <b>${st.value}</b> (${st.why}; add 1 per Famous Weapon/Armour).</p>
      <div class="form-group"><label>Track automatically</label><input type="checkbox" name="on" ${S("eyeEnabled") ? "checked" : ""}></div>
      <div class="form-group"><label>Region</label><select name="region">${["border", "wild", "dark"].map(r => `<option value="${r}" ${S("huntRegion") === r ? "selected" : ""}>${{ border: "Border Land (18)", wild: "Wild Land (16)", dark: "Dark Land (14)" }[r]}</option>`).join("")}</select></div>
      <div class="form-group"><label>Famous weapons/armour carried</label><input type="number" name="famous" value="0" min="0"></div>
      <div class="form-group"><label>Set Eye Awareness to</label><input type="number" name="set" value="${cur}" min="0"></div>
      <p style="opacity:.7">Tip: at the start of each Adventuring Phase set it to the starting value.</p>`,
    buttons: [{ action: "start", label: `Start phase (= ${st.value} + famous)`, callback: (e, b) => ({ mode: "start", ...read(b) }) },
              { action: "save", label: "Save", default: true, callback: (e, b) => ({ mode: "save", ...read(b) }) }],
    rejectClose: false });
  function read(b) { const el = b.form.elements; return { on: el.on.checked, region: el.region.value, famous: Number(el.famous.value) || 0, set: Number(el.set.value) || 0 }; }
  if (!f) return;
  await game.settings.set(MOD, "eyeEnabled", f.on);
  await game.settings.set(MOD, "huntRegion", f.region);
  const val = f.mode === "start" ? st.value + f.famous : f.set;
  await c.update({ "system.eyeAwareness.value": val, "system.eyeAwareness.initial.value": f.mode === "start" ? val : (c.system.eyeAwareness?.initial?.value ?? 0) });
  ui.notifications.info(`Eye Awareness ${val} / Hunt ${huntThreshold()}${f.on ? "" : " (tracking off)"}`);
}


/* ===================== combat helpers ===================== */
// local (per browser) bookkeeping for the current round
export const attacksThisRound = new Map();   // `${combat}:${round}:${actor}` → true
export const spentThisRound = new Map();     // same key → Hate/Resolve spent

export function roundKey(combat, actor) { return `${combat?.id}:${combat?.round}:${actor?.id}`; }
export function combatOf(combatant) { return combatant?.combat ?? combatant?.parent ?? null; }

/** extra rules in the tor2e roll dialog (V1 Dialog, re-rendered on every change → idempotent) */
export function combatDialog(app, el) {
  if (!S("combatChecks")) return;
  const rd = app.rollData, combatant = rd?.combatant;
  if (!combatant || !el) return;
  const combat = combatOf(combatant), step = combat?.getCombatStep?.() ?? {};
  const attacker = combatant.actor, tActor = rd.target?.actor ?? rd.target?.document?.actor;
  app._th ??= {};
  const live = () => { const e = app.element; return (e?.[0] ?? e ?? el); };   // the dialog re-renders: always query the live DOM
  const notes = [];
  const form = el.querySelector("form") ?? el;
  const okBtn = el.closest(".app")?.querySelector('button[data-button="ok"]') ?? el.querySelector('button[data-button="ok"]');

  // 1. opening volley: a hero who sees it coming doubles the shield's Parry bonus (Core p.94)
  if (step.currentStepIsOpeningVolley && attacker?.type === "adversary" && tActor?.type === "character") {
    const shield = tActor.items.find(i => i.type === "armour" && i.system.group?.value === CONFIG.tor2e.constants.shield
      && i.system.equipped?.value && !i.system.dropped?.value);
    const bonus = shield ? (Number(shield.system.protection.value) || 0) + (Number(tActor.system.bonuses?.defense?.shieldParry) || 0) : 0;
    if (bonus && app._th.shield === undefined) {
      app._th.shield = bonus; rd.difficulty = Number(rd.difficulty) + bonus;
      const tn = el.querySelector("#difficulty"); if (tn) tn.value = rd.difficulty;
    }
    if (app._th.shield) notes.push(`🛡 Opening volley: ${esc(tActor.name)} sees it coming — shield doubled, <b>TN +${app._th.shield}</b> (Core p.94). Lower the TN if the hero was surprised.`);
  }

  // 2. close combat: only Rearward heroes may use ranged weapons (Core p.95)
  if (step.currentStepIsCloseCombat && attacker?.type === "character") {
    const weapon = attacker.items.find(i => i.type === "weapon" && i.name === rd.taskType);
    const stance = combatant.getCombatData?.()?.stance?.class;
    if (weapon?.system?.ranged?.value && stance !== "Tor2eRearwardStance" && !app._th.override) {
      notes.push(`<span style="color:#b00">🏹 ${esc(attacker.name)} is not in <b>Rearward</b> stance: in close combat only Rearward heroes may use ranged weapons (Core p.95). Choose a close-combat weapon.</span>
        <a data-th-override style="cursor:pointer;text-decoration:underline">GM override</a>`);
      if (okBtn) okBtn.disabled = true;
    } else if (okBtn) okBtn.disabled = false;
    // 3. one main action per round (Core p.97) — warn, don't block
    if (attacksThisRound.get(roundKey(combat, attacker)))
      notes.push(`⚠ ${esc(attacker.name)} has already attacked this round (one main action per round, Core p.97).`);
  }

  // 4. adversaries: spend 1 Hate/Resolve for +1d, at most Might per round (Core p.143)
  if (attacker?.type === "adversary" && attacker.system.hate) {
    const word = attacker.system.isHateMode?.value === false ? "Resolve" : "Hate";
    const left = attacker.system.hate.value ?? 0, might = attacker.system.might?.value ?? 1;
    const spent = spentThisRound.get(roundKey(combat, attacker)) ?? 0;
    const blocked = !app._th.spend && (left <= 0 || spent >= might);
    notes.push(`<label style="display:flex;gap:6px;align-items:center"><input type="checkbox" data-th-spend ${app._th.spend ? "checked" : ""} ${blocked ? "disabled" : ""}>
      Spend 1 ${word} for +1d — ${left} left, ${spent}/${might} spent this round${left <= 0 ? ` (0 ${word}: <b>Weary</b>)` : ""}</label>`);
  }

  // render notes (once per render)
  el.querySelector(".th-combat-notes")?.remove();
  if (notes.length) {
    const box = document.createElement("div");
    box.className = "th-combat-notes";
    box.style.cssText = "margin:4px 0;padding:6px;border:1px solid #8a6d3b;border-radius:4px;background:rgba(242,230,200,.85);color:#222;font-size:.9em";
    box.innerHTML = notes.map(n => `<div>${n}</div>`).join("");
    form.prepend(box);
    box.querySelector("[data-th-override]")?.addEventListener("click", () => { app._th.override = true; if (okBtn) okBtn.disabled = false; box.querySelector("[data-th-override]").parentElement.remove(); });
    box.querySelector("[data-th-spend]")?.addEventListener("change", ev => {
      // same as the system's own bonus-dice handler (_toggleInfoButtonValue + _updateRollFormula)
      const cur = Number(rd.bonusPenaltyDice ?? 0);
      const want = ev.target.checked ? Math.min(3, cur + 1) : Math.max(-3, cur - 1);
      app._th.spend = ev.target.checked;
      rd.bonusPenaltyDice = want;
      for (const b of rd.bonusesPenalties ?? []) b.checked = (b.value === want);
      app._updateRollFormula?.();
      app.render(true, { focus: true, height: "auto" });
    });
  }
  // remember the roll when it is made (capture: before the dialog closes)
  if (okBtn && !okBtn._thHooked) {
    okBtn._thHooked = true;
    okBtn.addEventListener("click", async () => {
      if (attacker?.type === "character" && step.currentStepIsCloseCombat) attacksThisRound.set(roundKey(combat, attacker), true);
      if (app._th.spend && attacker?.type === "adversary") {
        const k = roundKey(combat, attacker);
        spentThisRound.set(k, (spentThisRound.get(k) ?? 0) + 1);
        await attacker.update({ "system.hate.value": Math.max(0, (attacker.system.hate.value ?? 0) - 1) });
      }
    }, true);
  }
}
Hooks.on("renderTor2eRollDialog", (app, html) => {
  try { combatDialog(app, html instanceof HTMLElement ? html : html?.[0]); } catch (e) { console.error(`${MOD} | roll dialog`, e); }
});

/** run the system's own "Apply all" chat action on a fresh attack/protection card */
export async function autoApply(message) {
  if (!S("autoDamage") || !isMainGM() || !message.getCombatantState?.()) return;
  const opts = [];
  Hooks.call("getChatMessageContextOptions", ui.chat, opts);
  const label = game.i18n.localize("tor2e.combat.actions.applyAll");
  const li = document.createElement("li");
  li.dataset.messageId = message.id;
  const o = opts.find(o => o.label === label && String(o.icon).includes("fa-list-alt"));
  if (!o) return;
  let visible = true;
  try { visible = typeof o.visible === "function" ? o.visible(li) : true; } catch { visible = false; }
  if (!visible) return;
  await o.onClick(new Event("click"), li);
}

/** Misdeed reminder when a foe with Resolve (not a servant of the Shadow) is taken out (Core p.143, 138) */
Hooks.on("updateActor", async (actor, changes) => {
  if (!isMainGM() || actor.type !== "adversary" || actor.system.isHateMode?.value !== false) return;
  if (foundry.utils.getProperty(changes, "system.endurance.value") !== 0) return;   // adversaries: system.endurance (heroes: system.resources.endurance)
  await ChatMessage.create({ speaker: { alias: "Loremaster" }, whisper: gmIds(), flags: { [MOD]: { kind: "misdeed" } },
    content: `<div class="th-card"><h3>${esc(actor.name)} is down — a foe with Resolve</h3>
      <p>Killing someone who is not a servant of the Shadow may be a <b>Misdeed</b> (Core p.138, 143):</p>
      <ul><li>Who started the fight? Was there another way?</li><li>Was killing necessary, or was the foe ready to surrender or flee?</li></ul>
      <p>Self-defence: no Shadow · heedless cruelty 1 · killing a surrendered foe 4 · murder 4 + Scar.</p>
      <button type="button" data-th="open-shadow">⚖ Apply a Misdeed…</button></div>` });
});

/* adversary Heavy Blow = + Attribute Level (Core p.143); the system adds +1 for two-handed weapons as for heroes */
Hooks.once("ready", () => {
  const C = CONFIG.Actor.documentClass;
  if (!C?.prototype?._computeDamage || C.prototype._thPatched) return;
  const orig = C.prototype._computeDamage;
  C.prototype._computeDamage = function (weapon, bonus, heavy) {
    if (this.type !== "adversary") return orig.call(this, weapon, bonus, heavy);
    const had = Object.prototype.hasOwnProperty.call(this, "_isTwoHanded"), prev = this._isTwoHanded;
    this._isTwoHanded = () => false;
    try { return orig.call(this, weapon, bonus, heavy); }
    finally { if (had) this._isTwoHanded = prev; else delete this._isTwoHanded; }
  };
  C.prototype._thPatched = true;
});

/* ===================== hooks: Eye on rolls, Fatigue on Prolonged Rest ===================== */
Hooks.on("createChatMessage", async message => {
  if (!isMainGM()) return;
  // Prolonged Rest (tor2e rest card) in a safe refuge → −1 Fatigue (Core p.111)
  if (String(message.content).includes("person-in-bed") && S("safeRefuge")) {
    // the tor2e rest card has no speaker actor; the hero is in data-actor-id
    const id = message.speaker?.actor ?? String(message.content).match(/data-actor-id="([^"]+)"/)?.[1];
    const actor = game.actors.get(id);
    const fat = actor?.system?.resources?.travelLoad?.value ?? 0;
    if (actor && fat > 0) {
      await actor.update({ "system.resources.travelLoad.value": fat - 1 });
      await ChatMessage.create({ speaker: { alias: "Rest" }, content: `<p>${esc(actor.name)} sleeps in safety: Fatigue ${fat} → <b>${fat - 1}</b></p>` });
    }
  }
  // Game Control's "Remove the helm" manoeuvre only posts a card: take the helm off for real (its Load no longer counts)
  try { await removeHelmFromCard(message); } catch (e) { console.error(`${MOD} | remove helm`, e); }
  // combat: apply damage/effects of attack and protection cards automatically
  try { await autoApply(message); } catch (e) { console.error(`${MOD} | auto apply`, e); }
  // Eye Awareness: an Eye on a hero's roll outside combat (Core p.170)
  if (!S("eyeEnabled")) return;
  const roll = message.rolls?.[0];
  if (!roll?.data || roll.data.isCombatRoll || roll.data.shadowServant) return;
  const actor = game.actors.get(message.speaker?.actor);
  if (actor?.type !== "character") return;
  const feat = roll.dice?.find(d => d.constructor?.name?.includes("Feat"));
  const eye = feat?.results?.some(r => r.active !== false && r.result === 11);
  if (eye) await eyeAdd(1, `Eye of Sauron on ${actor.name}'s ${roll.data.flavor ?? "roll"}`);
});

/* ===================== chat buttons ===================== */
Hooks.on("renderChatMessageHTML", (message, html) => {
  // show the dice faces (Feat die!) of tor2e roll cards without clicking them open
  if (S("showDice")) html.querySelectorAll(".dice-tooltip").forEach(t => { if (t.querySelector(".tor2e-dice-tooltip")) { t.classList.add("expanded"); t.style.display = "block"; } });
  wireCard(message, html);
});
/** buttons of our cards — used by the chat log and by the tracker window (CardWindow) */
export function wireCard(message, html) {
  const s = message.flags?.[MOD];
  if (!s) return;
  if (!game.user.isGM) html.querySelectorAll(".th-row-buttons, button[data-th^='g-'], button[data-th^='x-'], button[data-th^='h-']").forEach(b => b.remove());
  html.querySelectorAll("button[data-th]").forEach(btn => btn.addEventListener("click", async ev => {
    ev.preventDefault();
    const action = btn.dataset.th, row = btn.dataset.row !== undefined ? Number(btn.dataset.row) : null;
    try {
      if (action === "player-roll") {
        const actor = game.actors.get(s.heroId);
        if (!actor?.isOwner) return ui.notifications.warn("This roll is for the hero's player.");
        if (s.resolved) return ui.notifications.info("Already rolled.");
        btn.disabled = true;
        const res = await rollStat(actor, s.ref, s.bonus);
        if (!res) { btn.disabled = false; return; }
        const payload = { type: "result", srcMsgId: s.srcMsgId, row: s.row, requestMsgId: message.id, res: { ...res, how: `${game.user.name} rolled in Foundry` } };
        if (game.user.isGM) await deliverResult(payload); else game.socket.emit(SOCKET, payload);
        return;
      }
      if (!game.user.isGM) return;
      if (action === "to-event") return journeyEvent();
      if (s.kind === "hoard") return hoardAction(message, action, row);
      if (action === "open-shadow") return shadowTest();
      if (s.kind === "group") {
        const st = s;
        if (action === "g-ask-all") { for (const [i, r] of st.rows.entries()) if (!r.res && !r.pending) await askPlayer(game.messages.get(message.id), i); return; }
        if (action === "g-roll-all") { for (const [i, r] of game.messages.get(message.id).flags[MOD].rows.entries()) if (!r.res && !r.pending) { const a = game.actors.get(r.heroId); const res = await rollStat(a, rowRef(st, r), rowBonus(st, r)); if (res) await resolveRow(game.messages.get(message.id), i, res); } return; }
        if (action === "x-window") return openCardWindow(message.id);
        if (action === "x-add") return addExtendedRolls(game.messages.get(message.id));
        if (action === "x-stop") return withLock(message.id, async () => { const m = game.messages.get(message.id), s2 = foundry.utils.deepClone(m.flags[MOD]); finishExtended(s2, true); await m.update({ content: groupCard(s2), [`flags.${MOD}`]: s2 }); });
        const r = game.messages.get(message.id).flags[MOD].rows[row]; if (!r || r.res) return;
        const a = game.actors.get(r.heroId), info = { ...statOf(a, rowRef(st, r)), bonus: rowBonus(st, r) };
        let res = null;
        if (action === "g-roll") res = await rollStat(a, rowRef(st, r), rowBonus(st, r));
        if (action === "g-physical") res = await physicalDice(a, info);
        if (action === "g-manual") res = await manualVerdict();
        if (action === "g-ask") return askPlayer(message, row);
        if (res) await resolveRow(message, row, res);
        return;
      }
      if (s.kind === "journey" && !s.resolved) {
        const actor = game.actors.get(s.heroId);
        let res = null;
        if (action === "gm-roll") res = actor ? await rollStat(actor, s.ref, s.bonus) : null;
        if (action === "physical") res = await physicalDice(actor, { ...statOf(actor, s.ref), bonus: s.bonus });
        if (action === "manual") res = await manualVerdict();
        if (action === "ask") return askPlayer(message);
        if (res) await resolveEvent(message, res);
      }
    } catch (err) { console.error(`${MOD} |`, err); ui.notifications.error(`Loremaster's Toolkit: ${err.message}`); }
  }));
}



/* ---------- tracker window: a card that stays in view while the chat scrolls (Councils, Skill endeavours) ---------- */
const { ApplicationV2: AppV2 } = foundry.applications.api;
export class CardWindow extends AppV2 {
  static DEFAULT_OPTIONS = { classes: ["tor2e-toolkit", "card-window"], window: { resizable: true, icon: "fa-solid fa-scroll" },
    position: { width: 380, top: 90, left: 120 } };
  constructor(messageId, options = {}) { super({ id: `tk-card-${messageId}`, ...options }); this.messageId = messageId; }
  get title() { const m = game.messages.get(this.messageId); return m?.speaker?.alias ?? "Card"; }
  async _renderHTML() {
    const m = game.messages.get(this.messageId), div = document.createElement("div");
    div.className = "chat-message message"; div.innerHTML = m ? m.content : "<p>The card was deleted.</p>";
    if (m) wireCard(m, div);
    return div;
  }
  _replaceHTML(result, content) { content.replaceChildren(result); }
}
export function openCardWindow(messageId) {
  const app = foundry.applications.instances.get(`tk-card-${messageId}`) ?? new CardWindow(messageId);
  return app.render({ force: true });
}
Hooks.on("updateChatMessage", m => { foundry.applications.instances.get(`tk-card-${m.id}`)?.render(); });
Hooks.on("deleteChatMessage", m => { foundry.applications.instances.get(`tk-card-${m.id}`)?.close(); });
Hooks.on("createChatMessage", m => {
  const st = m.flags?.[MOD];
  if (game.user.isGM && m.isAuthor && ["council", "endeavour"].includes(st?.purpose) && S("cardWindows")) openCardWindow(m.id);
});


/* ---------- "Remove the helm" (Game Control manoeuvre card) ---------- */
export async function removeHelmFromCard(message) {
  const html = String(message.content ?? "");
  if (!html.includes("tor2e-gc-chatreports") || !/Remove the helm|Retirer le casque/i.test(html)) return;
  const img = html.match(/<img\s+src="([^"]+)"/)?.[1];
  const heroes = game.actors.filter(a => a.type === "character");
  const actor = heroes.find(a => a.img === img) ?? heroes.find(a => a.prototypeToken?.texture?.src === img)
    ?? game.actors.get(message.speaker?.actor) ?? canvas.tokens?.controlled?.[0]?.actor;
  if (!actor) return ChatMessage.create({ speaker: { alias: "Combat" }, whisper: gmIds(), content: "<p>Remove the helm: could not tell which hero — unequip the helm on the sheet.</p>" });
  const helms = actor.items.filter(i => i.type === "armour" && i.system.group?.value === "head" && i.system.equipped?.value);
  if (!helms.length) return ChatMessage.create({ speaker: { alias: "Combat" }, content: `<p>${esc(actor.name)} wears no helm.</p>` });
  const load = helms.reduce((n, i) => n + (Number(i.system.load?.value) || 0), 0);
  await actor.updateEmbeddedDocuments("Item", helms.map(i => ({ _id: i.id, "system.equipped.value": false })));
  return ChatMessage.create({ speaker: { alias: "Combat" },
    content: `<p>🪖 ${esc(actor.name)} takes off ${helms.map(i => esc(i.name)).join(", ")} — no longer equipped${load ? `, Load −${load}` : ""}. Re-equip it on the sheet after the fight.</p>` });
}
