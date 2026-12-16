// What the issues say. Pure functions (tested by relay/test.mjs with node).
// The public issue never has the tester's email or the log; those go in the private repo.

const ANSWER = { worked: "✅ Worked", failed: "❌ Didn't work", unsure: "❔ Not sure", skipped: "⏭ Skipped" };

/** Text from the tester, safe in an issue: no @mentions (they'd notify people), no HTML, length-limited. */
export function clean(s, max = 2000) {
  return String(s ?? "")
    .slice(0, max)
    .replace(/@/g, "@​")
    .replace(/</g, "&lt;")
    .replace(/\|/g, "\\|")
    .replace(/\r?\n/g, " ");
}

function laserLine(r) {
  const l = r.laser ?? {};
  const name = [l.maker, l.model].filter(Boolean).join(" ") || l.name || "Unknown laser";
  const bits = [l.kind, l.motion, l.watts ? `${l.watts} W` : "", l.bed ? `${l.bed[0]} × ${l.bed[1]} mm` : ""].filter(Boolean);
  return { name: clean(name, 120), detail: clean(bits.join(", "), 200) };
}

export function title(r) {
  const steps = r.steps ?? [];
  const failed = steps.filter((s) => s.answer === "failed").length;
  const outcome = failed ? `${failed} of ${steps.length} steps didn't work` : `all ${steps.length} steps worked`;
  // from PiLight Recorder: another app running the laser, not PiLight
  if (r.app) return `Recording: ${laserLine(r).name} with ${clean(r.app, 60)} — ${steps.filter((s) => s.answer === "worked").length} of ${steps.length} steps worked`;
  return `Laser test: ${laserLine(r).name} — ${outcome}`;
}

export function labels(r) {
  const l = r.laser ?? {};
  const out = ["laser-test"];
  if (l.controller === "xtool") out.push("xtool");
  if (l.controller === "xtool" && /\bx1\b/i.test(l.model ?? "")) out.push("x1");
  if (l.controller === "grbl") out.push(/bambu/i.test(l.maker ?? "") ? "bambu" : "grbl");
  const os = String(r.computer ?? "");
  if (os.startsWith("macOS")) out.push("mac");
  else if (os.startsWith("Windows")) out.push("windows");
  else if (os) out.push("linux");
  if ((r.steps ?? []).some((s) => s.answer === "failed")) out.push("bug");
  return out;
}

/** The public issue on the issues repo. `privateRef` names the private report (a link only the developer can open). */
export function publicBody(r, privateRef) {
  const l = laserLine(r);
  const conn = r.connection ?? {};
  const rows = (r.steps ?? []).map((s) => `| ${clean(s.title, 60)} | ${ANSWER[s.answer] ?? "—"} | ${clean(s.comment, 500)} |`);
  const seen = (r.steps ?? [])
    .filter((s) => (s.seen ?? []).length)
    .map((s) => `**${clean(s.title, 60)}**\n${s.seen.slice(0, 30).map((x) => `- ${clean(x, 400)}`).join("\n")}`);
  const settings = r.settings ?? {};
  const out = [
    `**${r.app ? `Recording of ${clean(r.app, 60)}` : "Laser test"}** sent from PiLight ${clean(r.pilight, 20)} on ${clean(r.computer, 60)}.`,
    "",
    "| | |",
    "|---|---|",
    `| Laser | ${l.name}${l.detail ? ` (${l.detail})` : ""} |`,
    `| Controller | ${clean(r.laser?.controller, 30)}${r.laser?.family ? ` / ${clean(r.laser.family, 30)}` : ""} |`,
    `| Connection | ${clean(conn.link ?? conn.kind, 30)} |`,
    settings.power != null ? `| Test burn | ${clean(settings.power, 10)}% power, ${clean(settings.speed, 10)} mm/s |` : null,
    r.recorded ? (r.app ? `| Recording | Kept private |` : `| Maker's app | Recorded (kept private) |`) : null,
    r.jobFetched ? `| Maker's app job | Fetched from the laser (kept private) |` : null,
    r.measured != null ? `| Measured height | ${clean(r.measured, 10)} mm${settings.thickness != null ? ` (real: ${clean(settings.thickness, 10)} mm)` : ""} |` : null,
    "",
    "### Results",
    "",
    "| Step | Result | Comment |",
    "|---|---|---|",
    ...rows,
  ].filter((x) => x !== null);
  if (seen.length) out.push("", "<details><summary>What PiLight saw</summary>", "", ...seen.flatMap((x) => [x, ""]), "</details>");
  if (r.note) out.push("", "### Anything else", "", `> ${clean(r.note, 4000)}`);
  out.push("", "---", `The full connection log${r.contact ? " and the tester's contact details are" : " is"} in a private report (${privateRef}) that only PiLight's developer can open.`);
  return out.join("\n");
}

/** The private issue: who to contact, and where everything is. */
export function privateBody(r, publicUrl, files) {
  return [
    `Public issue: ${publicUrl}`,
    "",
    // in a code span: shown as typed, never a link or a mention
    `Contact: ${r.contact ? "`" + String(r.contact).slice(0, 200).replace(/[`\r\n]/g, "") + "`" : "(none given)"}`,
    "",
    "Files:",
    ...files.map((f) => `- ${f}`),
    r.note ? `\nAnything else:\n> ${clean(r.note, 4000)}` : "",
  ].join("\n");
}

// ------------------------------------------------------------------ Share This Laser

function sharedName(r) {
  const p = r.profile ?? {};
  return clean([p.maker, p.model].filter(Boolean).join(" ") || "Unknown laser", 120);
}

export function laserTitle(r) {
  return `New laser: ${sharedName(r)}`;
}

export function laserLabels(r) {
  const m = r.profile?.machine ?? {};
  const out = ["laser-profile"];
  if (m.controller === "xtool") out.push("xtool");
  if (m.controller === "grbl") out.push("grbl");
  const os = String(r.computer ?? "");
  if (os.startsWith("macOS")) out.push("mac");
  else if (os.startsWith("Windows")) out.push("windows");
  else if (os) out.push("linux");
  return out;
}

/** The public issue: what the laser is, never its settings file or the sender's email. */
export function laserBody(r, privateRef) {
  const p = r.profile ?? {};
  const m = p.machine ?? {};
  const usb = p.usb ? `${clean(p.usb.maker, 40)} ${clean(p.usb.product, 40)} (${Number(p.usb.vid).toString(16).padStart(4, "0")}:${Number(p.usb.pid).toString(16).padStart(4, "0")})` : null;
  const out = [
    `**A laser shared** from PiLight ${clean(r.pilight, 20)} on ${clean(r.computer, 60)}, to add to the Manufacturer / Model list.`,
    "",
    "| | |",
    "|---|---|",
    `| Laser | ${sharedName(r)} |`,
    `| Type | ${clean([m.kind, m.motion, m.watts ? `${m.watts} W` : ""].filter(Boolean).join(", "), 100)} |`,
    `| Work area | ${m.bedW && m.bedH ? `${clean(m.bedW, 10)} × ${clean(m.bedH, 10)} mm` : "—"} |`,
    `| Controller | ${clean(m.controller, 30)}${m.family ? ` / ${clean(m.family, 30)}` : ""} |`,
    `| Connection | ${clean(m.connKind, 30)} |`,
    usb ? `| On USB | ${usb} |` : null,
    p.lensCorrections ? `| Lens corrections | ${clean(p.lensCorrections, 80)} (included in the private settings) |` : null,
    Array.isArray(p.materials) && p.materials.length ? `| Material settings | ${p.materials.length} (in the private settings) |` : null,
  ].filter((x) => x !== null);
  if (r.note) out.push("", "### Notes from the sender", "", `> ${clean(r.note, 4000)}`);
  out.push("", "---", `The settings file${r.contact ? " and the sender's contact details are" : " is"} in a private report (${privateRef}) that only PiLight's developer can open.`);
  return out.join("\n");
}

// ------------------------------------------------------------------ "This laser works"

/** One public issue per model: "Works: Maker Model". */
export function worksTitle(r) {
  return `Works: ${clean([r.maker, r.model].filter(Boolean).join(" ") || "Unknown laser", 120)}`;
}

export function worksLabels(r) {
  const out = ["laser-works"];
  if (r.controller === "xtool") out.push("xtool");
  if (r.controller === "grbl") out.push("grbl");
  return out;
}

/** One confirmation: who (no one: nothing personal is sent), on what, over which connection. */
export function worksLine(r) {
  const conn = [r.connection, r.link].filter(Boolean).map((x) => clean(x, 30)).join(" / ");
  return `✅ Works for a PiLight ${clean(r.pilight, 20)} user on ${clean(r.computer, 60)}${conn ? `, connected by ${conn}` : ""}.`;
}

export function worksBody(r) {
  return [
    `**${clean([r.maker, r.model].filter(Boolean).join(" "), 120)}** was confirmed working by its owner from PiLight's Laser Settings ("It works").`,
    `Type: ${clean([r.kind, r.controller].filter(Boolean).join(", "), 80) || "—"}.`,
    "",
    worksLine(r),
    "",
    "---",
    "Further confirmations are added below as comments. Once it's confirmed, mark the model `verified` in PiLight's catalog.",
  ].join("\n");
}

/** Comments sent with "It works" (Test OK…): private, with the public issue's link and the contact, if given. */
export function worksPrivateBody(r, publicUrl) {
  return [
    `Public issue: ${publicUrl}`,
    "",
    `Contact: ${r.contact ? "`" + String(r.contact).slice(0, 200).replace(/[`\r\n]/g, "") + "`" : "(none given)"}`,
    "",
    worksLine(r),
    r.comment ? `\nComments:\n> ${clean(r.comment, 4000).replace(/\n/g, "\n> ")}` : "",
  ].join("\n");
}

// ------------------------------------------------------------------ Help ▸ Send Feedback

export function feedbackTitle(r) {
  const first = clean(String(r.message ?? "").split("\n")[0], 70).trim();
  return `Feedback: ${first || "(no text)"}${String(r.message ?? "").length > 70 ? "…" : ""}`;
}

/** Feedback goes only to the private repo: the message, the contact, and what it was sent from. */
export function feedbackBody(r) {
  return [
    `From PiLight ${clean(r.pilight, 20)} on ${clean(r.computer, 60)}${r.laser ? `, laser: ${clean(r.laser, 120)}` : ""}.`,
    "",
    `Contact: ${r.contact ? "`" + String(r.contact).slice(0, 200).replace(/[`\r\n]/g, "") + "`" : "(none given)"}`,
    "",
    `> ${clean(r.message, 8000).replace(/\n/g, "\n> ")}`,
  ].join("\n");
}
