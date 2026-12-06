// The laser: planning the output, connecting, jobs, framing, pause / stop, focus, material height and test grids.
import { pageSendsFor } from "../deviceTabs";
import { defaultSpeedUnit } from "../units";
import { xtoolProfileFor } from "../laserCatalog";
import { hideSimWindow, openSimWindow } from "../simLink";
import { patchMachine } from "../machineSettings";
import { getPrefs } from "../prefs";
import { save } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { rectPath, translate, unionBox } from "../geom";
import { commit, getState, makeLayer, newId, setState, toast, log } from "../store";
import { jobStarted, jobStopping } from "../jobLog";
import { onStart } from "../series";
import { PARAM_INFO, planTest, testName, type TestSpec } from "../materialTest";
import type { Item, Machine, TextSpec } from "../types";
import { controllerChanges, parseDollars } from "../grblSettings";
import { withGroups } from "./arrange";
import { advanceVars, hasVariableText, refreshVariableText } from "./production";
import { textToPaths } from "./text";
import { heldToRanges } from "../pidev/layerFields";

// ---------------------------------------------------------------- output

let genSeq = 0;
let outputMachine: unknown = null;
let outputHead = "";
let outputSel = "";

/**
 * The machine as the job will run: in Current position mode the head's
 * position goes in; without one (not connected) the job stays where it is.
 */
function placedMachine(given: Machine): Machine {
  // the manufacturer's pages' G-code, with this laser's values (docs/PIDEV.md §11.6)
  const sends = pageSendsFor(given);
  const m = sends.length ? { ...given, pageSends: sends } : given;
  const sf = m.startFrom;
  if (sf?.mode !== "current") return m;
  const st = getState().status;
  if (!getState().connected || !st?.hasPos) return { ...m, startFrom: { ...sf, mode: "absolute" } };
  return { ...m, startFrom: { ...sf, headX: st.x, headY: st.y } };
}
/** The document as it goes to the laser: every layer value held to its field's range on this laser
 *  (docs/PIDEV.md §5). PiLight changes values for no other reason. */
function withinRanges<D extends { layers: import("../types").Layer[] }>(doc: D, m: Machine): D {
  const { layers } = heldToRanges(doc.layers, m);
  return layers === doc.layers || layers.every((l, i) => l === doc.layers[i]) ? doc : { ...doc, layers };
}

const headKey = (m: Machine) => (m.startFrom?.mode === "current" ? `${m.startFrom.mode}:${m.startFrom.headX.toFixed(2)},${m.startFrom.headY.toFixed(2)}` : "");

export async function generateNow() {
  const s = getState();
  if (!s.machine) return null;
  const placed = placedMachine(s.machine);
  const hk = headKey(placed);
  // "Cut selected graphics": only the selection (whole groups) goes to the job
  const only = s.cutSelected && s.selection.length ? withGroups(s.selection, s.doc.items) : null;
  const sk = only ? only.slice().sort().join(",") : "";
  if (s.output && s.outputFor === s.doc && outputMachine === s.machine && outputHead === hk && outputSel === sk) return s.output;
  const seq = ++genSeq;
  const doc = withinRanges(only ? { ...s.doc, items: s.doc.items.filter((i) => only.includes(i.id)) } : s.doc, s.machine);
  setState({ generating: true, genError: null });
  try {
    const out = await api.generate(doc, placed);
    if (seq === genSeq) {
      outputMachine = s.machine;
      outputHead = hk;
      outputSel = sk;
      setState({ output: out, outputFor: s.doc, generating: false });
    }
    return out;
  } catch (e) {
    if (seq === genSeq) setState({ generating: false, genError: String(e) });
    toast(String(e), "error");
    return null;
  }
}

export async function exportMachineFile() {
  const out = await generateNow();
  if (!out) return;
  const ext = getState().drivers.find((d) => d.controller === getState().machine?.controller && d.ready)?.ext ?? "gcode";
  const path = await save({ filters: [{ name: "Machine file", extensions: [ext, "nc", "gc"] }], defaultPath: `job.${ext}` });
  if (!path) return;
  await api.writeText(path, out.gcode);
  toast(`Exported ${path.split(/[\\/]/).pop()}`);
}

/** Power × speed grid. Each cell gets its own layer so settings can differ. */
/** Tools ▸ Material Test…: open the generator. */
export function materialTest() {
  setState({ materialTestOpen: true });
}

/**
 * Build a test grid: one layer per cell (so each burns with its own values),
 * labels engraved on their own layer, the whole lot grouped so it moves as one.
 */
export async function materialTestGrid(spec: TestSpec) {
  const m = getState().machine;
  const galvo = m?.motion === "galvo";
  const plan = planTest(spec, defaultSpeedUnit(getState().units));
  const doc = getState().doc;
  const layers = [...doc.layers];
  const gid = newId("g");
  const items: Item[] = [];
  for (const c of plan.cells) {
    const l = makeLayer(layers.length, { ...c.settings, name: c.name });
    layers.push(l);
    items.push({ kind: "vector", id: newId(), layerId: l.id, name: c.name, paths: [rectPath(c.x, c.y, spec.cell, spec.cell)], groupId: gid });
  }
  if (plan.labels.length) {
    const lab = makeLayer(layers.length, { name: `${testName(spec)} labels`, mode: "fill", speed: galvo ? 1000 : Math.max(spec.base.speed, 100), powerMax: 30, interval: galvo ? 0.03 : 0.1, color: "#9aa3ad" });
    layers.push(lab);
    for (const t of plan.labels) {
      try {
        const ts: TextSpec = { content: t.text, font: "Helvetica", size: spec.labelSize, bold: true, italic: false };
        const paths = await textToPaths(ts, t.x, t.y);
        items.push({ kind: "vector", id: newId(), layerId: lab.id, name: `Label ${t.text}`, paths, groupId: gid });
      } catch {
        /* a missing label isn't worth failing the grid for */
      }
    }
  }
  // the whole test (squares and labels) goes in the middle of the work area
  const box = unionBox(items);
  const placed = box && m ? items.map((it) => translate(it, m.bedW / 2 - (box.minX + box.maxX) / 2, m.bedH / 2 - (box.minY + box.maxY) / 2)) : items;
  commit({ ...getState().doc, layers, items: [...getState().doc.items, ...placed] }, { selection: placed.map((i) => i.id) });
  const r = PARAM_INFO[spec.rows.param].label.toLowerCase(), c = PARAM_INFO[spec.cols.param].label.toLowerCase();
  toast(`Added “${testName(spec)}”, a ${spec.rows.count}×${spec.cols.count} test: rows = ${r}, columns = ${c}${plan.labels.length ? ", labels on their own layer" : ""}.`);
}

// ---------------------------------------------------------------- laser

/** The USB port a serial laser is on: the one it used last if it's still there, otherwise the first
 *  USB serial adapter plugged in (no port list to pick from; LightBurn-style "it just finds it").
 *  Only USB adapters count: built-in ports (macOS's debug console…) are never a laser. */
async function findSerialPort(saved: string): Promise<string> {
  const ports = (await api.listPorts().catch(() => [])).filter((p) => p.desc);
  if (saved && ports.some((p) => p.name === saved)) return saved;
  const port = ports[0];
  if (!port) throw new Error("No laser found on USB. Check the cable and that the laser is switched on.");
  log({ dir: "info", text: `Using USB port ${port.name}${port.desc ? ` (${port.desc})` : ""}.` });
  return port.name;
}

/** Ask the connected GRBL controller for `$$` and collect the replies for a moment. */
export async function readDollars(): Promise<Record<number, number>> {
  const before = getState().console.length;
  await api.sendLine("$$");
  await new Promise((r) => setTimeout(r, 1200));
  const lines = getState().console.slice(before).filter((m) => m.dir === "rx").map((m) => m.text);
  return parseDollars(lines);
}

/** Right after connecting a GRBL laser: read its own settings and use them where the saved ones differ (work area,
 *  max speed, acceleration, max power), with a line in the Console (no pop-up: the user, 2026-12-05). Many boards restart when the port opens, so it waits a
 *  moment and asks twice if the first gets no answer. The virtual laser is skipped (it's set from PiLight). */
async function syncFromController(session: number) {
  const m0 = getState().machine;
  if (!m0 || m0.controller !== "grbl" || getState().connKind === "virtual") return;
  const fresh = () => { const s = getState(); return s.connected && s.session === session && !s.progress?.running && s.machine?.id === m0.id; };
  for (const wait of [1500, 2500]) {
    await new Promise((r) => setTimeout(r, wait));
    if (!fresh()) return;
    const d = await readDollars().catch(() => ({}) as Record<number, number>);
    if (!Object.keys(d).length) continue;
    const m = getState().machine;
    if (!m || m.id !== m0.id) return;
    const { patch, changed } = controllerChanges(m, d);
    if (changed.length) {
      patchMachine(patch);
      log({ dir: "info", text: `Updated from the laser: ${changed.join(", ")}.` });
    }
    // GRBL lasers home here, once PiLight knows whether the laser has homing ($22) switched on
    if (getState().machine?.homeOnConnect && fresh()) home();
    return;
  }
  // the settings never came: go by what was saved
  if (m0.homeOnConnect && fresh()) home();
}

export async function connectLaser() {
  const s = getState();
  if (!s.machine) return;
  if (s.connKind === "file") return exportMachineFile();
  try {
    let address = s.address;
    if (s.connKind === "serial") {
      address = await findSerialPort(s.address);
      if (address !== s.address) {
        setState({ address });
        patchMachine({ connKind: "serial", address });
      }
    }
    await api.setSimSpeed(s.simSpeed);
    const session = await api.connect(s.connKind, address, s.machine);
    setState({ connected: true, status: null, progress: null, session });
    void syncFromController(session);
    // the virtual laser is watched in the Virtual Laser window
    if (s.connKind === "virtual") openSimWindow().catch(() => {});
    // lasers set to home when connected (not the virtual one, unless asked)
    if (s.machine.homeOnConnect && s.connKind !== "virtual" && s.machine.controller !== "grbl") home(); // GRBL: in syncFromController
  } catch (e) {
    toast(String(e), "error");
  }
}

/** At launch: connect to the last-used laser the way it connected before.
 * Quiet when it can't be reached (a note in the console, no error pop-up). */
export async function autoConnect() {
  const s = getState();
  const m = s.machine;
  if (!m || s.connected || !getPrefs().autoConnect) return;
  const k = m.connKind;
  if (!k || k === "file" || m.fileOnly) return;
  if (k !== "virtual" && k !== "serial" && !m.address) return; // never connected anywhere yet
  setState({ connKind: k, address: m.address ?? "" });
  try {
    const address = k === "serial" ? await findSerialPort(m.address ?? "") : m.address ?? "";
    if (address !== (m.address ?? "")) { setState({ address }); patchMachine({ address }); }
    await api.setSimSpeed(s.simSpeed);
    const session = await api.connect(k, address, m);
    setState({ connected: true, status: null, progress: null, session });
    void syncFromController(session);
    if (k === "virtual") openSimWindow().catch(() => {});
    log({ dir: "info", text: `Connected to ${m.name} automatically.` });
    if (m.homeOnConnect && k !== "virtual" && m.controller !== "grbl") home(); // GRBL: in syncFromController
  } catch (e) {
    log({ dir: "info", text: `Couldn't connect to ${m.name} automatically (${e}). Press Connect when it's ready.` });
  }
}

export async function disconnectLaser() {
  await api.disconnect();
  // the Virtual Laser window goes with the virtual laser (it comes back, burns and all, on Connect)
  if (getState().connKind === "virtual") hideSimWindow();
  setState({ connected: false, status: null });
}

/** Lasers that take the whole job as a file (xTool over the network): Start uploads it first. */
const UPLOADS = new Set(["xtool-v2", "xtool-wifi"]);

/** Galvo cards whose power control PiLight hasn't learned for this source (mirrors Rust `Machine::power_unknown`):
 *  JCZ drives UV (as recorded) and fiber / MOPA (published command list); BSL's mapping is
 *  the COX's RF CO2. */
export function galvoPowerUnknown(m: Pick<Machine, "controller" | "kind">): boolean {
  if (m.controller === "bjjcz") return !(m.kind === "uv" || m.kind === "fiber" || m.kind === "mopa");
  if (m.controller === "bsl") return m.kind !== "co2";
  return false;
}

export async function startJob() {
  const s = getState();
  if (s.upload) return toast("The job is still on its way to the laser.", "info");
  if (s.connKind === "file" && !s.connected) return exportMachineFile();
  if (!s.connected) return toast("Connect to a laser (or a virtual laser) first.", "error");
  if (s.machine && s.connKind !== "virtual" && galvoPowerUnknown(s.machine))
    return toast(`PiLight doesn't know how this laser's card sets the power of its ${s.machine.kind === "mopa" ? "MOPA" : s.machine.kind} source yet, so it won't burn with it (framing works). Help ▸ Test My Laser can record the manufacturer's software setting the power.`, "error");
  if (s.machine?.startFrom?.mode === "current" && !s.status?.hasPos)
    return toast("Start From is set to Current position, but the laser hasn't reported where the head is yet.", "error");
  if (hasVariableText()) await refreshVariableText(); // dates / times are "now"
  const out = await generateNow();
  if (!out) return;
  if (!out.stats.moves) return toast("Nothing to burn — add shapes and enable a layer.", "error");
  // values outside what this laser takes go at its limit: say which
  const held = s.machine ? heldToRanges(s.doc.layers, s.machine).held : [];
  if (held.length) {
    log({ dir: "info", text: `Outside this laser's range, sent at its limit: ${held.join("; ")}.` });
    toast(`${held.length === 1 ? "One setting is" : `${held.length} settings are`} outside this laser's range and will be sent at its limit: ${held.slice(0, 3).join("; ")}${held.length > 3 ? "…" : ""}`, "info");
  }
  if (s.connKind === "virtual") await openSimWindow(); // watch it burn, from the first move
  // "Sending the job to the laser…" from here until the laser has the file (or it fails)
  const uploads = !!s.connKind && UPLOADS.has(s.connKind);
  if (uploads) setState({ upload: { state: "preparing", since: Date.now() } });
  try {
  if (s.machine && ((s.machine.controller === "xtool" && s.machine.family === "xtool-v2" && s.connKind === "xtool-v2") || s.connKind === "usb-galvo")) {
    // xTool V2 (X1, M2, …): send the prepared job file; the machine pairs and runs it on a button press.
    // Galvo cards on USB (BSL): the same planned job; the session turns it into the card's moves.
    const only = s.cutSelected && s.selection.length ? withGroups(s.selection, s.doc.items) : null;
    const jobDoc = withinRanges(only ? { ...s.doc, items: s.doc.items.filter((i) => only.includes(i.id)) } : s.doc, s.machine);
    await api.sendXtoolV2Job(jobDoc, placedMachine(s.machine), s.materialHeight);
  } else {
    await api.startJob(out.gcode);
  }
  } catch (e) {
    if (uploads) setState({ upload: null });
    throw e;
  }
  const st = getState();
  setState({ series: onStart(st.series, st.seriesCfg) });
  jobStarted({
    project: st.projectPath ? st.projectPath.split(/[\\/]/).pop()!.replace(/\.(pilight|smeb)$/, "") : "Untitled",
    machine: st.machine?.name ?? "",
    connection: st.connKind,
    layers: out.layerIds.map((id) => st.doc.layers.find((l) => l.id === id)?.name ?? id),
    estimateS: out.stats.timeS,
    cutMm: out.stats.cutMm,
  });
  await advanceVars();
}

/** What Frame traces: the job, plus tool layers (never burned, but framed: guides and jigs show where the
 * work goes). With output-on tool layers the frame is planned from a copy where they're plain line layers. */
async function frameOutput() {
  const s = getState();
  if (!s.machine) return null;
  if (!s.doc.layers.some((l) => l.mode === "tool" && l.enabled)) return generateNow();
  const only = s.cutSelected && s.selection.length ? withGroups(s.selection, s.doc.items) : null;
  const doc = {
    ...s.doc,
    items: only ? s.doc.items.filter((i) => only.includes(i.id)) : s.doc.items,
    layers: s.doc.layers.map((l) => (l.mode === "tool" ? { ...l, mode: "line" as const, passes: 1 } : l)),
  };
  try {
    return await api.generate(withinRanges(doc, s.machine), placedMachine(s.machine));
  } catch (e) {
    toast(String(e), "error");
    return null;
  }
}

export async function frameJob() {
  const s = getState();
  if (!s.connected) return toast("Connect to a laser (or a virtual laser) first.", "error");
  const out = await frameOutput();
  if (!out || !s.machine) return;
  const b = out.stats.bbox;
  // An empty job's bbox comes back as Infinity, which JSON turns into null —
  // and isFinite(null) is true, so guard on the move count and real numbers.
  const finite = (v: number | null | undefined) => typeof v === "number" && isFinite(v);
  if (!out.stats.moves || !finite(b.minX) || !finite(b.minY) || !finite(b.maxX) || !finite(b.maxY) || b.maxX < b.minX) {
    return toast("Nothing to frame — add a shape on a layer with its output on.", "error");
  }
  const m = s.machine;
  if ((m.controller === "xtool" && m.family === "xtool-v2" && s.connKind === "xtool-v2") || s.connKind === "usb-galvo") {
    // xTool V2 (X1…): the machine traces the outline with its red dot, started on its button;
    // galvo cards on USB (BSL): the session traces it laser-off until Stop
    const loop: [number, number][] =
      s.frameMode === "outline" && out.hull && out.hull.length >= 3
        ? out.hull.map(([x, y]) => [x, y] as [number, number])
        : [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]];
    // galvo lasers (USB cards, xTool galvos) keep tracing until stopped: the Frame button then reads "Framing…"
    const loops = s.connKind === "usb-galvo" || m.motion === "galvo";
    return api
      .frameXtoolV2([...loop, loop[0]], placedMachine(m), s.materialHeight)
      .then(() => { if (loops) setState({ framing: true }); })
      .catch((e) => toast(String(e), "error"));
  }
  const tm = (x: number, y: number) => {
    if (m.origin === "frontLeft") return [x, m.bedH - y];
    if (m.origin === "center") return [x - m.bedW / 2, m.bedH / 2 - y];
    return [x, y];
  };
  const f = Math.min(m.maxRate, 3000);
  const st = getState().status;
  const hull = out.hull;
  let moves: string[];
  const r = m.rotary;
  if (r?.enabled && m.motion === "gantry") {
    // same surface → rotation mapping as the job (top edge stays put)
    const corners =
      s.frameMode === "outline" && hull && hull.length >= 3
        ? [...hull, hull[0]]
        : [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY], [b.minX, b.minY]];
    const surf = Math.PI * (r.kind === "roller" ? r.rollerDiameter : r.objectDiameter);
    const k = (r.axis === "y" ? r.stepsPerRotation / r.yStepsPerMm : 360) / surf;
    const sign = r.reverse ? -1 : 1;
    moves = corners.map(([x, y]) => {
      const d = sign * k * (y - b.minY);
      if (r.axis === "a") {
        const [mx] = tm(x, b.minY);
        return `G1 X${mx.toFixed(3)} A${d.toFixed(3)} F${f}`;
      }
      const [mx, my] = tm(x, b.minY + d);
      return `G1 X${mx.toFixed(3)} Y${my.toFixed(3)} F${f}`;
    });
  } else {
    // Trace the loop starting at the point nearest the head, so each side is
    // drawn once and the head finishes exactly where it began (in
    // Current-position mode that point is the job's anchor — no doubled side).
    const loop = (
      s.frameMode === "outline" && hull && hull.length >= 3
        ? hull
        : [[b.minX, b.minY], [b.maxX, b.minY], [b.maxX, b.maxY], [b.minX, b.maxY]]
    ).map(([x, y]) => tm(x, y));
    let start = 0;
    if (st?.hasPos) {
      let best = Infinity;
      loop.forEach(([x, y], i) => {
        const d = (x - st.mx) ** 2 + (y - st.my) ** 2;
        if (d < best) {
          best = d;
          start = i;
        }
      });
    }
    const path = loop.map((_, i) => loop[(start + i) % loop.length]);
    path.push(path[0]); // close the loop back to the start point
    moves = path.map(([x, y]) => `G1 X${x.toFixed(3)} Y${y.toFixed(3)} F${f}`);
  }
  // xTool jobs start with G92 X0 Y0 at the head's position, so a frame must
  // use the same origin and return there, or the next job would shift.
  const lines =
    m.controller === "xtool"
      ? [...(m.homeFirst ? ["M28"] : []), "G92 X0 Y0", "G90", "M5", ...moves, `G0 X0 Y0 F${f}`]
      : ["G90", "M5", ...moves];
  await api.frameJob(lines.join("\n"));
}

let paused = false;
export async function pauseResume() {
  paused = !paused;
  await api.realtime(paused ? 0x21 : 0x7e);
}

/** Galvo lasers on USB with auto focus (ComMarker COX): the head finds the best height with its sensor. */
export function canAutoFocus(s = getState()) {
  return s.connKind === "usb-galvo" && s.machine?.controller === "bsl" && !!s.machine.autoFocus;
}

export async function focusLaser() {
  const s = getState();
  if (!s.connected || !s.machine) return toast("Connect to the laser first.", "error");
  setState({ measuring: true });
  try {
    await api.measureXtoolHeight({ x: 0, y: 0 }, placedMachine(s.machine), 0);
  } catch (e) {
    setState({ measuring: false });
    toast(String(e), "error");
  }
}

export async function stopLaser() {
  paused = false;
  setState({ framing: false });
  jobStopping();
  setState({ series: { kind: "idle" } });
  await api.stopJob().catch(() => {});
}

export const home = () => api.sendLine("$H").catch((e) => toast(String(e), "error"));

export function jog(dx: number, dy: number, step: number, feed: number) {
  // design Y is down; machine Y direction depends on origin
  const m = getState().machine;
  const ySign = m?.origin === "rearLeft" ? 1 : -1;
  api.sendLine(`$J=G91 G21 X${(dx * step).toFixed(3)} Y${(dy * step * ySign).toFixed(3)} F${feed}`).catch((e) => toast(String(e), "error"));
}

/** Move the laser head (beam off) over a point of the selection: (fx, fy) = 0 / 0.5 / 1 across and down its box.
 *  A relative jog from where the head says it is, so it doesn't matter whether the laser reports machine or work
 *  coordinates. GRBL lasers with a moving head only. */
export function moveLaserToSelection(fx: number, fy: number) {
  const s = getState();
  const m = s.machine;
  const b = unionBox(s.doc.items.filter((i) => s.selection.includes(i.id)));
  if (!m || !b) return;
  if (!s.connected || !s.status?.hasPos) return toast("Connect to the laser first, so PiLight knows where the head is.", "error");
  const tx = b.minX + fx * (b.maxX - b.minX), ty = b.minY + fy * (b.maxY - b.minY);
  if (tx < 0 || ty < 0 || tx > m.bedW || ty > m.bedH) return toast("That point is off the work area.", "error");
  jog(tx - s.status.x, ty - s.status.y, 1, Math.min(m.maxRate || 3000, 6000));
}

/** One rotary jog: turn the object so its surface moves `surface` mm in design Y (+ = down the design),
 * with the same surface → rotation scale as jobs. `feed` is the speed on the surface, mm/min. */
export function rotaryLine(surface: number, feed: number) {
  const m = getState().machine!;
  const r = m.rotary;
  const turn = Math.PI * (r.kind === "roller" ? r.rollerDiameter : r.objectDiameter);
  const k = (r.axis === "y" ? r.stepsPerRotation / Math.max(r.yStepsPerMm, 1e-9) : 360) / Math.max(turn, 1e-9);
  let d = (r.reverse ? -1 : 1) * k * surface;
  // design Y is down; on the Y port the machine Y direction depends on the origin (as jog)
  if (r.axis === "y" && m.origin !== "rearLeft") d = -d;
  // never faster than the machine allows (A: degrees/min, capped at 20 turns a minute)
  const f = Math.max(1, Math.round(Math.min(r.axis === "y" ? m.maxRate : 7200, feed * k)));
  return `$J=G91 G21 ${r.axis === "y" ? "Y" : "A"}${d.toFixed(3)} F${f}`;
}

/** Move pane, rotary on: turn the object by `step` mm of its surface (dir −1 = ▲, +1 = ▼). */
export function rotaryJog(dir: 1 | -1, step: number, feed: number) {
  const s = getState();
  if (!s.machine || !s.connected) return toast("Connect to the laser first.", "error");
  api.sendLine(rotaryLine(dir * step, feed)).catch((e) => toast(String(e), "error"));
}

/** Rotary test: turn the object once round (its circumference on the surface), then back to where it was.
 * A correct setup brings a mark on the object right round to where it started. */
export function rotaryTest() {
  const s = getState();
  if (!s.machine || !s.connected) return toast("Connect to the laser first.", "error");
  const circ = Math.PI * s.machine.rotary.objectDiameter;
  // about 3 s each way
  const feed = (circ / 3) * 60;
  (async () => {
    await api.sendLine(rotaryLine(circ, feed));
    await api.sendLine(rotaryLine(-circ, feed));
  })().catch((e) => toast(String(e), "error"));
}

/** This laser can measure the material with its red dot (a measured catalog profile). */
export function canMeasureHeight(s = getState()) {
  return setsOwnFocus(s) && (!!xtoolProfileFor(s.machine) || s.machine?.motion === "galvo" || focusesByBedLift(s));
}

/** Lasers that measure with their head's distance sensor and raise the bed to focus (the P-series): their driver's
 *  `focus` option, from their device (docs/PIDEV.md §6.3). */
export function focusesByBedLift(s = getState()) {
  return s.machine?.options?.focus === "bedLift";
}

/** xTool galvos (F2 Ultra): the lift position its auto-focus reports on the bare bed, mm; material
 * height = reported z − this. The user's F2 Ultra, 2026-12-01: bare bed 7.62, a 5.94 mm jig plate 13.56. */
const GS_BED_Z = 7.62;

/** Lasers that set their own focus height from the material height (xTool X1 and kin, over the network). */
/** Lasers whose camera comes with their driver (xTool's own cameras): the Camera pane uses it whatever the
 *  laser's Camera setting says, so Laser Settings shows it instead of a switch. */
export function cameraFromDriver(m: Machine | null | undefined) {
  return !!m && (!!xtoolProfileFor(m) || (m.controller === "xtool" && m.family === "xtool-v2"));
}

/** Where the laser's Auto focus setting does something: BSL galvo lasers get a Focus button (`canAutoFocus`). */
export const autoFocusMatters = (m: Machine | null | undefined) => m?.controller === "bsl";

export function setsOwnFocus(s = getState()) {
  return !!s.machine && s.machine.controller === "xtool" && s.machine.family === "xtool-v2";
}

export function setMaterialHeight(h: number) {
  const v = Math.max(0, Math.round(h * 10) / 10);
  setState({ materialHeight: v });
  try {
    localStorage.setItem("pilight.materialHeight", String(v));
  } catch {
    /* not saved; fine */
  }
}

/** Show the material-height target so it can be placed (then "Measure here" measures). */
export function startHeightPick() {
  const s = getState();
  if (!s.machine || !s.connected || s.connKind !== "xtool-v2") return toast("Connect to the laser over the network first.", "error");
  // a galvo (F2 Ultra) measures at the field's center: no target to place
  if (s.machine.motion === "galvo") return void measureMaterial();
  setState({ heightPicking: true });
}

export const cancelHeightPick = () => setState({ heightPicking: false });

/** Measure the material height with the laser's red dot, at the target on the canvas. */
export async function measureMaterial() {
  const s = getState();
  if (!s.machine || !s.connected || s.connKind !== "xtool-v2") return toast("Connect to the laser over the network first.", "error");
  setState({ measuring: true });
  try {
    const m = s.machine;
    if (m.motion === "galvo") {
      // F2 Ultra: its own auto-focus at the center; it focuses itself and reports the height
      await api.measureXtoolHeight({ x: m.bedW / 2, y: m.bedH / 2 }, placedMachine(m), GS_BED_Z);
      return;
    }
    if (focusesByBedLift(s)) {
      // P3: its own distance sensor at the target; the bed moves to focus
      const at = s.heightTarget ?? { x: m.bedW / 2, y: m.bedH / 2 };
      await api.measureXtoolHeight(at, placedMachine(m), 0);
      return;
    }
    const profile = xtoolProfileFor(m);
    if (!profile) {
      setState({ measuring: false, heightPicking: false });
      return toast("PiLight hasn't been set up to measure with this model yet — type the material height instead.", "error");
    }
    const at = s.heightTarget ?? { x: m.bedW / 2, y: m.bedH / 2 };
    await api.measureXtoolHeight(at, placedMachine(m), profile.bedBelowFocus);
  } catch (e) {
    setState({ measuring: false, heightPicking: false });
    toast(String(e), "error");
  }
}
