// Laser test: walks someone with a laser PiLight hasn't been tried on (or one that won't connect) through
// connecting, framing, a tiny burn, Measure and the camera, the way new lasers are checked during
// development. Every step and answer is written into one connection log (Rust connlog.rs) next to the
// laser traffic it caused, and the answers plus what PiLight saw are collected into a report.
// The test shapes live on a page of their own ("Laser test"), removed again when the test closes.
import { useEffect, useMemo, useRef, useState } from "react";
import { save } from "@tauri-apps/plugin-dialog";
import { downloadDir, join } from "@tauri-apps/api/path";
import { api } from "../lib/api";
import { LINK_LABEL, isIp, isUsbAddress, linkOf } from "../lib/connKinds";
import { canMeasureHeight, connectLaser, disconnectLaser, frameJob, home, jog, pauseResume, startHeightPick, startJob, stopLaser } from "../lib/actions";
import { refreshXtoolField, snapXtool } from "../lib/cameraRuntime";
import { rectPath } from "../lib/geom";
import { addPage, commit, getState, makeLayer, newId, removePage, setState, switchPage, useStore } from "../lib/store";
import type { Doc, Layer, Machine, VectorItem } from "../lib/types";
import { makerAppFor } from "../lib/laserCatalog";
import { Num } from "./fields";
import { fmtLen } from "../lib/units";
import { capsFor } from "../lib/caps";
import { driverFields, ownDriver } from "../lib/pidev/drivers";

type Answer = "worked" | "failed" | "unsure" | "skipped";
const ANSWERS: [Answer, string][] = [["worked", "Worked"], ["failed", "Didn't work"], ["unsure", "Not sure"], ["skipped", "Skip"]];

interface StepResult {
  answer?: Answer;
  comment: string;
  /** what PiLight saw during the step: results, messages shown, readings */
  seen: string[];
}

type StepId = "connect" | "status" | "move" | "frame" | "burn" | "measure" | "camera" | "studio" | "send";
const IS_MAC = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
const IS_LINUX = typeof navigator !== "undefined" && /Linux/.test(navigator.platform);

interface StepDef {
  id: StepId;
  title: string;
  /** in the step bar */
  short: string;
  question?: string;
}

/** The steps that apply to this laser. */
function stepsFor(m: Machine): StepDef[] {
  const c = capsFor(m);
  const canMove = m.motion !== "galvo" && c.jog;
  const s: StepDef[] = [
    { id: "connect", title: "Connect", short: "Connect", question: "Did PiLight connect to the laser?" },
    { id: "status", title: "Laser status", short: "Status", question: "Does that match the laser (switched on, not busy)?" },
  ];
  if (canMove) s.push({ id: "move", title: "Move the head", short: "Move", question: "Did the head move the way the buttons say?" });
  s.push({ id: "frame", title: "Frame", short: "Frame", question: "Did the laser trace the square where it is on the screen?" });
  s.push({ id: "burn", title: "Tiny test burn", short: "Burn", question: "Did each square burn a mark, in the right place?" });
  if (canMeasureHeight({ ...getState(), machine: m })) s.push({ id: "measure", title: "Measure", short: "Measure", question: "Is the measured height close to the real thickness?" });
  if (capsFor(m).camera !== "none") s.push({ id: "camera", title: "Camera", short: "Camera", question: "Did a photo arrive, lined up with the squares on screen?" });
  // on the network, PiLight can learn what it couldn't do by recording the manufacturer's app (xTool Studio, LightBurn…) doing it
  const app = makerAppFor(m);
  if (recordWay(m) || c.lastJob)
    s.push({ id: "studio", title: `Show PiLight how ${app} does it`, short: app === "xTool Studio" ? "Studio" : "App", question: `Did ${app} do what PiLight couldn't?` });
  s.push({ id: "send", title: "Send the report", short: "Send" });
  return s;
}

/** How the manufacturer's app can be recorded for this laser, if it can: xTool on the network through the Mac's redirect;
 *  GRBL on the network through the redirect on a Mac or Linux, elsewhere by pointing the app at PiLight (127.0.0.1);
 *  GRBL on USB by adding it in the app as a network laser at 127.0.0.1 (PiLight passes it on to the USB port);
 *  a Ruida on the network by setting its address in the app to 127.0.0.1. */
function recordWay(m: Machine): "redirect" | "point" | "serial" | "ruida" | null {
  const rec = capsFor(m).recorder;
  if (rec === "xtool" && m.connKind !== "serial" && !isUsbAddress(m.address)) return "redirect";
  if (rec === "grbl" && m.connKind === "tcp" && isIp(m.address ?? "")) return IS_MAC || IS_LINUX ? "redirect" : "point";
  if (rec === "grbl" && m.connKind === "serial" && m.address) return "serial";
  // Ruida has no driver yet, so nothing but its controller to go by
  if (m.controller === "ruida" && isIp(m.address ?? "")) return "ruida";
  return null;
}

/** The laser's own ports for the recorder (empty = xTool's). */
function recordPorts(m: Machine): number[] {
  if (capsFor(m).recorder !== "grbl") return [];
  const port = Number((m.address ?? "").split(":")[1]);
  return [port > 0 ? port : 23];
}

/** Two laser sources in one head (xTool F2 Ultra: MOPA + diode, picked per layer by its driver's Laser source
 *  field): one test square each. */
const sourcesFor = (m: Machine): string[] =>
  driverFields(ownDriver(m), m.kind, m.motion).has("laserSource") ? ["mopa", "diode"] : [""];

/** The test page's design: a 20 mm square to frame, or small squares (one per source) to burn, centered on the bed. */
function testDoc(m: Machine, kind: "frame" | "burn", power: number, speed: number): Doc {
  const cx = m.bedW / 2;
  const cy = m.bedH / 2;
  const sq = (layer: Layer, x: number, y: number, size: number, name: string): VectorItem =>
    ({ kind: "vector", id: newId(), layerId: layer.id, name, paths: [rectPath(x - size / 2, y - size / 2, size, size)] });
  if (kind === "frame") {
    const l = makeLayer(0, { name: "Test square", powerMax: power, speed });
    return { layers: [l], items: [sq(l, cx, cy, 20, "Test square")] };
  }
  const srcs = sourcesFor(m);
  const layers = srcs.map((src, i) =>
    makeLayer(i, { name: src ? `Test ${src === "mopa" ? "MOPA" : "diode"}` : "Test burn", powerMax: power, speed, laserSource: src || undefined, airAssist: false }));
  const items = layers.map((l, i) => sq(l, cx + (i - (srcs.length - 1) / 2) * 10, cy, 5, l.name));
  return { layers, items };
}

export function LaserTestWizard() {
  const m0 = useStore((s) => s.laserTest);
  if (!m0) return null;
  return <Wizard key={m0.id} start={m0} />;
}

function Wizard({ start }: { start: Machine }) {
  const machine = useStore((s) => s.machine) ?? start;
  const connected = useStore((s) => s.connected);
  const connKind = useStore((s) => s.connKind);
  const address = useStore((s) => s.address);
  const status = useStore((s) => s.status);
  const progress = useStore((s) => s.progress);
  const toastMsg = useStore((s) => s.toast);
  const consoleMsgs = useStore((s) => s.console);
  const height = useStore((s) => s.materialHeight);
  const units = useStore((s) => s.units);
  const m: Machine = { ...machine, connKind, address };
  const steps = useMemo(() => stepsFor(machine), [machine.id]);
  const [at, setAt] = useState(0);
  const [results, setResults] = useState<Record<string, StepResult>>({});
  const [busy, setBusy] = useState("");
  const [power, setPower] = useState(10);
  const [speed, setSpeed] = useState(machine.motion === "galvo" ? 200 : 20);
  const [thickness, setThickness] = useState<number | null>(null);
  const [email, setEmail] = useState("");
  const [note, setNote] = useState("");
  const [sent, setSent] = useState<{ ok: boolean; text: string; issue?: string } | null>(null);
  const [sending, setSending] = useState(false);
  // this build can send straight to GitHub (the relay is set up); otherwise the report is saved as a file
  const [canSend, setCanSend] = useState(false);
  useEffect(() => { api.canSendReports().then(setCanSend).catch(() => setCanSend(false)); }, []);
  const page = useRef<{ test: string; back: string } | null>(null);
  // the manufacturer's app recording (studio step)
  const [rec, setRec] = useState<{ recording: boolean; connections: number; bytes: number; seconds: number; ready: boolean; listen?: number | null } | null>(null);
  const [recBusy, setRecBusy] = useState(false);
  /** the local port the manufacturer's app was pointed at (to remind the tester to change it back) */
  const [pointedAt, setPointedAt] = useState<number | null>(null);
  /** the recording way used instead of the usual one (Linux, when the redirect couldn't be set up) */
  const [wayOverride, setWayOverride] = useState<"point" | null>(null);
  /** the manufacturer's last job, fetched back from the laser (what PiLight said about it), for newer xTools */
  const [job, setJob] = useState<string | null>(null);
  useEffect(() => {
    if (!rec?.recording) return;
    const t = setInterval(() => api.recorderStatus().then(setRec).catch(() => {}), 1000);
    return () => clearInterval(t);
  }, [rec?.recording]);
  const consoleSeen = useRef(0);
  const step = steps[at];

  const mark = (text: string) => api.connlogMark(text).catch(() => {});
  const res = (id: string): StepResult => results[id] ?? { comment: "", seen: [] };
  const patch = (id: string, p: Partial<StepResult>) => setResults((r) => ({ ...r, [id]: { ...res(id), ...r[id], ...p } }));
  const see = (text: string) => {
    mark(`seen: ${text}`);
    setResults((r) => { const cur = r[step.id] ?? { comment: "", seen: [] }; return { ...r, [step.id]: { ...cur, seen: [...cur.seen, text] } }; });
  };
  /** run an action, noting that it was pressed and anything it threw */
  const act = async (label: string, f: () => unknown) => {
    mark(`pressed ${label}`);
    setBusy(label);
    try { await f(); } catch (e) { see(`${label} failed: ${e}`); }
    setBusy("");
  };

  // one log for the whole test; the laser is the one being tested
  useEffect(() => {
    setState({ machine: start, connKind: start.connKind ?? "virtual", address: start.address ?? "" });
    api.connlogBegin(start, start.connKind ?? "", start.address ?? "").then(() => mark(`=== Step 1: ${steps[0].title} ===`));
    consoleSeen.current = getState().console.length;
    api.recorderClear().catch(() => {});
    return () => {
      // a recording left running is stopped (and its redirect removed) when the test closes
      api.recorderStatus().then((r) => { if (r.recording) api.recorderStop().catch(() => {}); }).catch(() => {});
      api.connlogEnd().catch(() => {});
    };
  }, []);
  // messages PiLight shows (pop-ups, Console errors) belong to the step they happened in
  useEffect(() => { if (toastMsg) see(`${toastMsg.kind === "error" ? "error shown" : "message shown"}: ${toastMsg.text}`); }, [toastMsg]);
  useEffect(() => {
    const fresh = consoleMsgs.slice(consoleSeen.current);
    consoleSeen.current = consoleMsgs.length;
    for (const c of fresh) {
      if (c.dir !== "error") continue;
      see(`console error: ${c.text}`);
      if (step.id === "connect" && /pair/i.test(c.text)) patch("connect", { answer: "failed" });
    }
  }, [consoleMsgs]);
  // automatic answers where PiLight can tell
  useEffect(() => { if (connected && step.id === "connect" && !res("connect").answer) patch("connect", { answer: "worked" }); }, [connected]);
  // a laser reporting Idle is what's expected: Worked is picked in advance (it can still be changed)
  useEffect(() => {
    if (step.id === "status" && status && /idle/i.test(status.state) && !res("status").answer) {
      patch("status", { answer: "worked" });
      mark(`answer: worked (picked by PiLight: the laser reports ${status.state})`);
    }
  }, [step.id, status?.state]);
  const ranJob = useRef(false);
  useEffect(() => {
    if (progress?.running) ranJob.current = true;
    else if (ranJob.current && progress) { ranJob.current = false; see(`job ended: ${progress.acked}/${progress.total}${progress.byTime ? " (by time)" : ""}`); }
  }, [progress?.running]);

  // the test shapes, on a page of their own
  const showTest = (kind: "frame" | "burn") => {
    const doc = testDoc(machine, kind, power, speed);
    if (!page.current) {
      const back = getState().pageId;
      addPage("Laser test", doc);
      page.current = { test: getState().pageId, back };
    } else {
      if (getState().pageId !== page.current.test) switchPage(page.current.test);
      commit(doc, { selection: [] });
    }
  };
  useEffect(() => {
    if (step.id === "frame") showTest("frame");
    if (step.id === "burn") showTest("burn");
  }, [step.id]);
  // power / speed changes go to the test layers
  useEffect(() => {
    if (step.id !== "burn" || !page.current || getState().pageId !== page.current.test) return;
    const d = getState().doc;
    commit({ ...d, layers: d.layers.map((l) => ({ ...l, powerMax: power, speed })) });
  }, [power, speed]);

  const framed = useRef(false);
  const go = (i: number) => {
    // a frame still tracing (galvos loop until stopped) is stopped when moving on
    if (step.id === "frame" && framed.current) {
      framed.current = false;
      mark("leaving Frame: stopping the frame");
      stopLaser().catch(() => {});
    }
    const r = res(step.id);
    if (step.question) mark(`answer for ${step.title}: ${r.answer ?? "(none)"}${r.comment ? ` — ${r.comment}` : ""}`);
    setAt(i);
    mark(`=== Step ${i + 1}: ${steps[i].title} ===`);
  };
  const close = async () => {
    mark("test closed");
    if (getState().progress?.running) await stopLaser().catch(() => {});
    if (page.current) {
      const p = page.current;
      if (getState().pages.some((x) => x.id === p.back)) switchPage(p.back);
      removePage(p.test);
    }
    setState({ laserTest: null });
  };

  const report = () => ({
    kind: "laser-test",
    laser: { name: machine.name, maker: machine.maker, model: machine.model, kind: machine.kind, motion: machine.motion, controller: machine.controller, family: machine.family, watts: machine.watts, bed: [machine.bedW, machine.bedH] },
    connection: { kind: connKind, link: linkOf(m) },
    steps: steps.filter((s) => s.question).map((s) => ({ id: s.id, title: s.title, question: s.question, ...res(s.id) })),
    settings: { power, speed, thickness },
    measured: height,
    recorded: !!rec?.ready,
    jobFetched: !!job,
    contact: email.trim() || undefined,
    note: note.trim() || undefined,
    made: new Date().toISOString(),
  });
  const saveReport = async () => {
    const r = report();
    mark(`report: ${JSON.stringify({ ...r, contact: r.contact ? "(given)" : undefined })}`);
    const name = `PiLight laser test - ${machine.name}.zip`.replace(/[\\/:*?"<>|]/g, "-");
    const dir = await downloadDir().catch(() => "");
    const path = await save({ defaultPath: dir ? await join(dir, name) : name, filters: [{ name: "Zip", extensions: ["zip"] }] });
    if (!path) return;
    try {
      await api.saveTestReport(path, r);
      api.revealFile(path).catch(() => {});
      setSent({ ok: true, text: `Saved ${path.split(/[\\/]/).pop()}. Thank you! Please send this file to whoever gave you PiLight.` });
    } catch (e) {
      setSent({ ok: false, text: String(e) });
    }
  };

  const sendReport = async () => {
    const r = report();
    mark(`report: ${JSON.stringify({ ...r, contact: r.contact ? "(given)" : undefined })}`);
    setSending(true);
    setSent(null);
    try {
      const issue = await api.sendTestReport(r);
      setSent({ ok: true, issue, text: "Sent. Thank you! You can follow it on GitHub (no account needed to read it)." });
    } catch (e) {
      setSent({ ok: false, text: String(e) });
    }
    setSending(false);
  };

  const r = res(step.id);
  const link = linkOf(m);
  const caps = capsFor(machine);
  const galvo = machine.motion === "galvo";
  // the job and the frame wait for the laser's button (gantries; galvos trace until Stop)
  const button = caps.buttonStart && !galvo;

  const body = () => {
    switch (step.id) {
      case "connect":
        return (
          <>
            <p>
              PiLight connects to <b>{machine.name}</b> by {link ? LINK_LABEL[link] : connKind}
              {address && !isUsbAddress(address) ? <> at <b>{address}</b></> : null}. Switch the laser on and quit the manufacturer's app (it
              can hold the connection).
            </p>
            {link !== "usb" && connKind !== "virtual" && (
              <label className="field">
                <span className="field-label">IP address</span>
                <input className="wide" value={address} disabled={connected} placeholder="e.g. 192.168.1.50" onChange={(e) => setState({ address: e.target.value })} />
              </label>
            )}
            {caps.buttonStart && <p className="muted-text">The first time, the laser shows a prompt or asks for a button press: answer it straight away, it only waits a few seconds.</p>}
            <div className="row">
              <button className="btn" disabled={!!busy || connected || (link !== "usb" && connKind !== "serial" && !isIp(address))}
                onClick={() => act("Test link", async () => see(`Test link: ${await api.testLink(connKind, address, m).catch((e) => `failed: ${e}`)}`))}>Test link</button>
              {connected
                ? <button className="btn" onClick={() => act("Disconnect", disconnectLaser)}>Disconnect</button>
                : <button className="btn primary" disabled={!!busy} onClick={() => act("Connect", connectLaser)}>Connect</button>}
              <span className={connected ? "ok" : "muted-text"}>{connected ? "Connected" : "Not connected"}</span>
            </div>
          </>
        );
      case "status":
        return (
          <>
            <p>What the laser reports:</p>
            <div className="lt-readout">
              {status ? <>State: <b>{status.state}</b>{status.hasPos && <> · head at X {status.mx.toFixed(1)}, Y {status.my.toFixed(1)}</>}</> : "Nothing reported yet."}
            </div>
            <div className="row"><button className="btn small" onClick={() => see(`status: ${JSON.stringify(getState().status)}`)}>Note this</button></div>
          </>
        );
      case "move":
        return (
          <>
            <p>Make sure nothing is in the way of the head.</p>
            <div className="row">
              {caps.grblCommands && <button className="btn" disabled={!connected} onClick={() => act("Home", home)}>Home</button>}
              <button className="btn" disabled={!connected} onClick={() => act("Right 10 mm", () => jog(1, 0, 10, 1500))}>Right {fmtLen(10, units)}</button>
              <button className="btn" disabled={!connected} onClick={() => act("Back 10 mm", () => jog(0, -1, 10, 1500))}>Back {fmtLen(10, units)} (away from you)</button>
            </div>
          </>
        );
      case "frame":
        return (
          <>
            <p>A {fmtLen(20, units)} square is on the work area, in the middle (the “Laser test” page). Frame traces its outline {button ? "with the red dot" : "with a low-power or pointer beam"}; nothing is burned.</p>
            {button && <p className="muted-text">This laser waits for you to press its button to start the frame.</p>}
            {galvo && <p className="muted-text">Galvo lasers keep tracing until you press Stop.</p>}
            <div className="row">
              <button className="btn primary" disabled={!connected || !!busy} onClick={() => { framed.current = true; act("Frame", () => frameJob()); }}>Frame</button>
              <button className="btn" disabled={!connected} onClick={() => act("Stop", stopLaser)}>Stop</button>
            </div>
          </>
        );
      case "burn":
        return (
          <>
            <p>
              Put a piece of scrap material in the middle of the bed{galvo || caps.ownFocus ? " and focus on it (Measure, or the laser's own focus)" : " and focus the laser on it"}.
              {sourcesFor(machine).length > 1 ? ` Two ${fmtLen(5, units)} squares burn: the left one with the MOPA source, the right one with the diode.` : ` A ${fmtLen(5, units)} square burns in the middle.`}
            </p>
            <div className="grid2">
              <Num label="Power" unit="%" value={power} min={1} max={30} step={1} onChange={setPower} hint="Keep it low for a first try; raise it if nothing marks" />
              <Num label="Speed" unit="mm/s" value={speed} min={1} max={galvo ? 2000 : 200} step={1} onChange={setSpeed} />
            </div>
            {button && <p className="muted-text">This laser waits for you to press its button to start.</p>}
            <div className="row">
              <button className="btn primary" disabled={!connected || !!busy || !!progress?.running} onClick={() => act("Start", startJob)}>Start</button>
              <button className="btn" disabled={!connected || !progress?.running} onClick={() => act("Pause / Resume", pauseResume)}>Pause / Resume</button>
              <button className="btn" disabled={!connected} onClick={() => act("Stop", stopLaser)}>Stop</button>
              {progress?.running && <span className="muted-text">Running…</span>}
            </div>
            <p className="muted-text">If you can, try Pause and then Resume while it burns. Never leave a running laser.</p>
          </>
        );
      case "measure":
        return (
          <>
            <p>Leave the scrap on the bed and measure its height.{galvo ? " The laser measures in the middle." : " Click on the scrap in the work area to pick where."}</p>
            <div className="grid2">
              <Num label="Real thickness" unit="mm" value={thickness ?? 0} min={0} max={100} step={0.1} onChange={(v) => setThickness(v)} hint="From a ruler or calipers" />
              <div className="lt-readout">Measured: <b>{fmtLen(+height.toFixed(1), units)}</b></div>
            </div>
            <div className="row">
              <button className="btn primary" disabled={!connected || !!busy} onClick={() => act("Measure", startHeightPick)}>Measure</button>
              <button className="btn small" onClick={() => see(`measured ${getState().materialHeight} mm; real ${thickness ?? "?"} mm`)}>Note this</button>
            </div>
          </>
        );
      case "camera":
        return (
          <>
            <p>Leave the burned squares on the bed and take a photo. It appears on the work area.</p>
            <div className="row">
              <button className="btn primary" disabled={!connected || !!busy}
                onClick={() => act("Take photo", async () => {
                  if (galvo) see(`photo: ${await refreshXtoolField()}`);
                  else { const img = await snapXtool(); see(`photo: ${img.naturalWidth}×${img.naturalHeight}`); }
                })}>{busy === "Take photo" ? "Taking photo…" : "Take photo"}</button>
            </div>
          </>
        );
      case "studio": {
        const app = makerAppFor(machine);
        // on Linux, if the redirect can't be set up (no password, no nftables), the app is pointed at PiLight instead
        const way = wayOverride ?? recordWay(machine);
        const host = (machine.address ?? "").split(":")[0];
        const port = recordPorts(machine)[0];
        const recStart = () => act("Start recording", async () => {
          setRecBusy(true);
          try {
            // PiLight lets go of the laser so the manufacturer's app can connect to it
            if (getState().connected) { if (!(await disconnectLaser())) return; see(`PiLight disconnected so ${app} can connect`); }
            try {
              see(await api.recorderStart(machine.address ?? "", recordPorts(machine), way ?? "redirect", machine.baud));
            } catch (e) {
              if (!(way === "redirect" && IS_LINUX && caps.recorder === "grbl")) throw e;
              see(`${e} PiLight will record it another way: you change the laser's address in ${app} instead. Press Start recording again.`);
              setWayOverride("point");
              return;
            }
            const r = await api.recorderStatus();
            setRec(r);
            if (r.listen) setPointedAt(r.listen);
          } finally { setRecBusy(false); }
        });
        const recStop = () => act("Stop recording", async () => {
          setRecBusy(true);
          try { see(await api.recorderStop()); setRec(await api.recorderStatus()); } finally { setRecBusy(false); }
        });
        const mmss = (t: number) => `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
        // newer xTools keep the last job they ran: PiLight asks for it back (no recording needed)
        const fetchJob = () => act("Fetch the job", async () => {
          if (getState().connected) { if (!(await disconnectLaser())) return; see(`PiLight disconnected so ${app} can connect`); }
          const what = await api.makerJobFetch(machine.address ?? "", machine.id);
          see(what);
          setJob(what);
        });
        const fetchPart = caps.lastJob && (
          <>
            <p>If something didn't work here, PiLight can learn it from a job {app} sends: the laser keeps the last job it ran, and PiLight asks it for a copy. Serial numbers and network addresses in it are blanked, and it's kept private.</p>
            <ol className="lt-list">
              <li>{connected ? <>Press <b>Disconnect</b> so {app} can use the laser, then open</> : "Open"} {app} and connect to the laser.</li>
              <li>In {app}, run what didn't work here as a tiny job at low power on scrap: a small square is enough. Wait until it has finished.</li>
              <li>Disconnect {app} from the laser, then press <b>Fetch the job</b>.</li>
            </ol>
            <div className="row">
              {connected && <button className="btn" disabled={!!busy} onClick={() => act("Disconnect", disconnectLaser)}>Disconnect</button>}
              <button className="btn primary" disabled={!!busy || !!rec?.recording} onClick={fetchJob}>{busy === "Fetch the job" ? "Fetching…" : job ? "Fetch again" : "Fetch the job"}</button>
              {job && busy !== "Fetch the job" && <span className="ok">Got it. It goes with your report.</span>}
            </div>
          </>
        );
        const canRecord = !!way && !(way === "redirect" && !IS_MAC && !(IS_LINUX && caps.recorder === "grbl"));
        if (fetchPart && !canRecord) return fetchPart;
        if (!canRecord) return <p>Recording {app} works on a Mac for now. Press Skip to go on.</p>;
        const listen = rec?.listen ?? pointedAt;
        return (
          <>
            {fetchPart}
            {fetchPart && <h4 className="lt-or">Or record {app} while you use it</h4>}
            <p>{fetchPart ? `For what a job doesn't show (the camera, focusing), PiLight can record what ${app} says to the laser.` : `If something didn't work here, PiLight can learn it from ${app}: it records what ${app} says to the laser while you use it.`} Pairing codes, serial numbers and Wi-Fi details are blanked before it's sent.</p>
            {way === "redirect" ? (
              <ol className="lt-list">
                <li>Press <b>Start recording</b>. {IS_MAC ? "Your Mac" : "Your computer"} asks for your password: PiLight needs it to pass {app}'s connection through its recorder. It's all put back when you stop.</li>
                <li>Quit {app} if it's open, then open it and connect to the laser.</li>
                <li>In {app}, do what didn't work here: {app === "xTool Studio" ? "take a camera photo, frame a small shape, or run a tiny job" : "frame a small shape or run a tiny job"} at low power on scrap.</li>
                <li>Press <b>Stop recording</b>.</li>
              </ol>
            ) : way === "ruida" ? (
              <ol className="lt-list">
                <li>Press <b>Start recording</b>.</li>
                <li>In {app}, open your laser's device settings and change its IP address to <b>127.0.0.1</b>. Note the address it had: <b>{host}</b>.</li>
                <li>Connect in {app} and do what didn't work here: frame a small shape or run a tiny job at low power on scrap.</li>
                <li>Press <b>Stop recording</b>, then set the address in {app} back to <b>{host}</b>.</li>
              </ol>
            ) : way === "serial" ? (
              <ol className="lt-list">
                <li>If {app} is connected to the laser, disconnect it there (PiLight needs the USB port), then press <b>Start recording</b>.</li>
                <li>In {app}, add your laser once more as a network laser: <b>Devices</b> ▸ <b>Create Manually</b> ▸ <b>GRBL</b> ▸ <b>Ethernet/TCP</b>, address <b>127.0.0.1</b>{listen ? <>, port <b>{listen}</b></> : " (PiLight shows the port here)"}, with the same work area. Pick that one and connect.</li>
                <li>Do what didn't work here: frame a small shape or run a tiny job at low power on scrap.</li>
                <li>Press <b>Stop recording</b>. In {app}, go back to your usual laser (you can delete the 127.0.0.1 one).</li>
              </ol>
            ) : (
              <ol className="lt-list">
                <li>Press <b>Start recording</b>.</li>
                <li>In {app}, open your laser's device settings and change its address to <b>127.0.0.1</b>{listen ? <>, port <b>{listen}</b></> : " (PiLight shows the port here)"}. Note the address it had: <b>{machine.address}</b>.</li>
                <li>Connect in {app} and do what didn't work here: frame a small shape or run a tiny job at low power on scrap.</li>
                <li>Press <b>Stop recording</b>, then set the address in {app} back to <b>{host}</b>{port !== 23 ? <>, port <b>{port}</b></> : null}.</li>
              </ol>
            )}
            <div className="row">
              {!rec?.recording
                ? <button className={fetchPart ? "btn" : "btn primary"} disabled={recBusy || !!busy} onClick={recStart}>{rec?.ready ? "Record again" : "Start recording"}</button>
                : <button className="btn primary" disabled={recBusy} onClick={recStop}>Stop recording</button>}
              {rec?.recording && (
                <span className="muted-text">
                  ● Recording {mmss(rec.seconds)} · {rec.connections ? `${rec.connections} connection${rec.connections > 1 ? "s" : ""}, ${Math.max(1, Math.round(rec.bytes / 1024))} KB` : `waiting for ${app}…`}
                </span>
              )}
              {!rec?.recording && rec?.ready && <span className="ok">Recorded. It goes with your report.</span>}
            </div>
            {rec?.recording && !rec.connections && rec.seconds > 30 && (
              <div className="muted-text">{way === "redirect"
                ? `Nothing yet. If ${app} was already open, quit it completely and open it again: it may still be using its old connection.`
                : way === "ruida"
                  ? `Nothing yet. Check that ${app}'s laser address is 127.0.0.1, and connect in ${app}.`
                  : `Nothing yet. Check that ${app} is set to 127.0.0.1, port ${listen}, and press Connect in ${app}.`}</div>
            )}
            {way === "serial" && !rec?.recording && pointedAt != null && (
              <div className="muted-text">Remember to pick your usual laser in {app} again.</div>
            )}
            {(way === "point" || way === "ruida") && !rec?.recording && pointedAt != null && (
              <div className="muted-text">Remember to set the laser's address in {app} back to <b>{host}</b>{way === "point" && port !== 23 ? `, port ${port}` : ""}.</div>
            )}
          </>
        );
      }
      case "send":
        return (
          <>
            <p>Thanks! The report has your answers, what PiLight saw, and the log of what it said to the laser. Pairing codes, serial numbers and Wi-Fi details are left out.</p>
            {canSend && <p className="muted-text">Your answers, comments and “Anything else” appear in a public issue on GitHub. Your email and the full log are only seen by PiLight's developer.</p>}
            <div className="lt-summary">
              {steps.filter((s) => s.question).map((s) => (
                <div key={s.id}><span>{s.title}</span><b className={res(s.id).answer === "worked" ? "ok" : res(s.id).answer === "failed" ? "err" : ""}>{ANSWERS.find(([a]) => a === res(s.id).answer)?.[1] ?? "—"}</b></div>
              ))}
            </div>
            {sent?.issue ? (
              <>
                <div className="ok">{sent.text}</div>
                <button className="link-btn lt-issue" onClick={() => api.openUrl(sent.issue!)}>{sent.issue}</button>
                <p className="muted-text">{email.trim() ? "Your email went with it, privately, so PiLight's developer can get back to you." : "No email was given, so questions will be asked on the issue page."}</p>
              </>
            ) : (
              <>
                <p className="muted-text">Before you send: add your email if you're happy to be asked questions, and anything else worth knowing.</p>
                <label className="field">
                  <span className="field-label">Your email (optional{canSend ? ", kept private" : ""})</span>
                  <input className="wide" type="email" placeholder="So PiLight's developer can ask you questions" value={email} onChange={(e) => setEmail(e.target.value)} />
                </label>
                <label className="field">
                  <span className="field-label">Anything else?{canSend ? " (public)" : ""}</span>
                  <textarea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What you expected, what happened, anything odd" />
                </label>
                <div className="row">
                  {canSend
                    ? <button className="btn primary" disabled={sending} onClick={sendReport}>{sending ? "Sending…" : "Send report"}</button>
                    : <button className="btn primary" onClick={saveReport}>Save report…</button>}
                  {canSend && sent && !sent.ok && <button className="btn" onClick={saveReport}>Save it as a file instead…</button>}
                </div>
                {sent && <div className={sent.ok ? "ok" : "err"}>{sent.text}</div>}
              </>
            )}
          </>
        );
    }
  };

  // looks and sits like the Add Laser wizard it's often opened from
  return (
    <div className="modal-back">
      <div className="modal wizard laser-test" role="dialog" aria-label="Test my laser">
        <header>
          <h2>Test my laser</h2>
          <ol className="wiz-steps">
            {steps.map((s, i) => <li key={s.id} className={i === at ? "on" : i < at ? "done" : ""} title={s.title}>{s.short}</li>)}
          </ol>
          <button className="icon-btn" onClick={close} title="Close the test">✕</button>
        </header>
        <div className="wiz-body">
          <div className="wiz-form lt-body">
            <p className="wiz-lead">{step.title} <span className="muted-text lt-name">· {machine.name}</span></p>
            {body()}
            {step.question && (
              <div className="lt-question">
                <div className="field-label">{step.question}</div>
                <div className="row">
                  {ANSWERS.map(([a, label]) => (
                    <button key={a} className={`btn small${r.answer === a ? " primary" : ""}`} onClick={() => { patch(step.id, { answer: a }); mark(`answer: ${a}`); }}>{label}</button>
                  ))}
                </div>
                <input className="wide" placeholder="Comment (optional): what you saw" value={r.comment} onChange={(e) => patch(step.id, { comment: e.target.value })} />
              </div>
            )}
          </div>
        </div>
        <footer>
          {at > 0 && <button className="btn" onClick={() => go(at - 1)}>Back</button>}
          <span className="muted-text lt-hint">{step.question && !r.answer ? "Answer, or Skip, to go on." : ""}</span>
          <span className="spacer" />
          <button className="btn" onClick={close}>{at < steps.length - 1 ? "Cancel" : "Close"}</button>
          {at < steps.length - 1 && <button className="btn primary" disabled={!!step.question && !r.answer} onClick={() => go(at + 1)}>Next</button>}
        </footer>
      </div>
    </div>
  );
}
