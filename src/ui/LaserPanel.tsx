import { useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { clearConsole, setState, toast, useStore, type ConnKind } from "../lib/store";
import { canAutoFocus, connectLaser, disconnectLaser, exportMachineFile, focusLaser, openLaserTest, frameJob, home, jog, pauseResume, startJob, stopLaser } from "../lib/actions";
import { Num, Section, Segmented, Select, Toggle } from "./fields";
import { fmtSizeU, type Units } from "../lib/units";
import { upY } from "../lib/coords";

// design points shown with 0,0 at the lower left
const fmtPt = (x: number, y: number, u: Units) => (u === "in" ? `${(x / 25.4).toFixed(2)}, ${(upY(y) / 25.4).toFixed(2)} in` : `${x.toFixed(1)}, ${upY(y).toFixed(1)} mm`);
import { CameraPanel } from "./CameraPanel";
import { RotaryPanel } from "./RotaryPanel";
import { patchMachine } from "../lib/machineSettings";
import { USB_ADDRESS, connKindsFor, isUsbAddress, linksFor } from "../lib/connKinds";
import type { StartFrom } from "../lib/types";
import { VariableTextBox } from "./VariableText";
import { openMachineSettings, openNewMachine } from "./MachineDialog";
import { MenuIcon } from "./MenuIcon";
import { showConsoleMenu } from "./contextMenu";
import { loadMacros, macroLines, newMacroId, saveMacros, type Macro } from "../lib/macros";
import { clearJobs, jobList, jobsCsv, onJobs, type JobRecord, type JobResult } from "../lib/jobLog";
import { ask, save } from "@tauri-apps/plugin-dialog";
import { canMeasureHeight, cancelHeightPick, measureMaterial, setMaterialHeight, setsOwnFocus, startHeightPick } from "../lib/actions";
import { cancelSeries, addRegistrationMarks, alignToPrint, exportArtworkSvg, hasVariableText, useSelectedAsMarks } from "../lib/actions";
import { lengthError } from "../lib/printCut";
import { describe } from "../lib/series";
import type { Pt } from "../lib/types";

const KIND_LABEL: Record<string, string> = { diode: "Diode", co2: "CO2", fiber: "Fiber", mopa: "MOPA", uv: "UV" };

export function fmtTime(s: number) {
  if (!isFinite(s)) return "—";
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = Math.round(s % 60);
  return h ? `${h}h ${m}m` : m ? `${m}m ${sec}s` : `${sec}s`;
}

/** Elapsed against the estimate: "1m 20s elapsed · about 2m 05s left (estimate 3m 25s)",
 * "… 15s over the estimate", or at the end "took 3m 40s (estimate 3m 25s)". */
function timing(elapsed: number, estimate: number, running: boolean) {
  if (!(estimate > 0)) return running ? `${fmtTime(elapsed)} elapsed` : `took ${fmtTime(elapsed)}`;
  if (!running) return `took ${fmtTime(elapsed)} (estimate ${fmtTime(estimate)})`;
  const left = estimate - elapsed;
  return left >= 0
    ? `${fmtTime(elapsed)} elapsed · about ${fmtTime(left)} left (estimate ${fmtTime(estimate)})`
    : `${fmtTime(elapsed)} elapsed · ${fmtTime(-left)} over the estimate (${fmtTime(estimate)})`;
}

const ANCHOR_NAMES = ["Top left", "Top", "Top right", "Left", "Centre", "Right", "Bottom left", "Bottom", "Bottom right"];

/** Start From: absolute / current position / user origin, plus the 9-point job origin. */
function StartFromBox() {
  const machine = useStore((s) => s.machine)!;
  const status = useStore((s) => s.status);
  const connected = useStore((s) => s.connected);
  const sf = machine.startFrom ?? { mode: "absolute", anchor: 6, userX: 0, userY: 0, headX: 0, headY: 0 };
  const set = (p: Partial<StartFrom>) => patchMachine({ startFrom: { ...sf, ...p } });
  const havePos = connected && !!status?.hasPos;
  const units = useStore((s) => s.units);
  return (
    <div className="start-from">
      <Select
        label="Start from"
        value={sf.mode}
        onChange={(mode) => set({ mode })}
        options={[["absolute", "Absolute"], ["current", "Current position"], ["user", "User origin"]]}
        hint="Where the job is placed: as on the design (Absolute), at the head, or at an origin you set"
      />
      {sf.mode !== "absolute" && (
        <div className="start-from-row">
          <div className="anchor-grid" title="Job origin: the point of the design that lands on the head / origin">
            {ANCHOR_NAMES.map((n, i) => (
              <button key={n} className={i === sf.anchor ? "on" : ""} title={n} onClick={() => set({ anchor: i })} />
            ))}
          </div>
          <div className="start-from-info">
            {sf.mode === "current" ? (
              <span>{ANCHOR_NAMES[sf.anchor]} of the job goes where the head is{havePos ? ` (${fmtPt(status!.x, status!.y, units)})` : " — connect to read it"}.</span>
            ) : (
              <>
                <span>{ANCHOR_NAMES[sf.anchor]} of the job goes on the origin at ({fmtPt(sf.userX, sf.userY, units)}).</span>
                <button className="btn small" disabled={!havePos} onClick={() => status && set({ userX: status.x, userY: status.y })} title="Save the head's position as the user origin">
                  Set origin here
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/** Print & Cut: line the cut up with a print by jogging to its two registration marks. */
function PrintCutBox() {
  const marks = useStore((s) => s.doc.regMarks);
  const status = useStore((s) => s.status);
  const connected = useStore((s) => s.connected);
  const units = useStore((s) => s.units);
  const [m1, setM1] = useState<Pt | null>(null);
  const [m2, setM2] = useState<Pt | null>(null);
  const [scale, setScale] = useState(false);
  const havePos = connected && !!status?.hasPos;
  const here = (): Pt | null => (status ? { x: status.x, y: status.y } : null);
  const fmt = (p: Pt) => fmtPt(p.x, p.y, units);
  const err = marks && m1 && m2 ? lengthError(marks.p1, marks.p2, m1, m2) : null;
  return (
    <div className="print-cut">
      <div className="row">
        <button className="btn small" onClick={addRegistrationMarks} title="Two marks round the selection (or everything), on a layer that isn't burned">Add marks</button>
        <button className="btn small" onClick={useSelectedAsMarks} title="Your artwork already has marks: select the two of them">Use 2 selected</button>
        <button className="btn small" onClick={exportArtworkSvg} title="Print this at 100 % with the marks">Export SVG…</button>
      </div>
      {!marks ? (
        <div className="muted-text">1. Add marks (or pick your own) · 2. print the artwork at actual size · 3. put the print on the bed · 4. jog to each mark and record it · 5. align.</div>
      ) : (
        <>
          <div className="pc-step">
            <span>Mark 1 <em>(top-left)</em>: {m1 ? <b>{fmt(m1)}</b> : <span className="muted-text">jog the laser onto it</span>}</span>
            <button className="btn small" disabled={!havePos} onClick={() => setM1(here())}>Record</button>
          </div>
          <div className="pc-step">
            <span>Mark 2 <em>(bottom-right)</em>: {m2 ? <b>{fmt(m2)}</b> : <span className="muted-text">then onto this one</span>}</span>
            <button className="btn small" disabled={!havePos} onClick={() => setM2(here())}>Record</button>
          </div>
          {err != null && (
            <div className={Math.abs(err) > 1 ? "warning" : "muted-text"}>
              Marks measured {Math.abs(err).toFixed(2)} mm {err >= 0 ? "further apart" : "closer together"} than designed{Math.abs(err) > 1 ? " — check you're on the right marks" : ""}.
            </div>
          )}
          <div className="row">
            <Toggle label="Allow scale" value={scale} onChange={setScale} hint="Stretch the cut to match if your printer shrinks or grows prints slightly" />
            <span className="spacer" />
            <button
              className="btn small primary"
              disabled={!m1 || !m2}
              onClick={() => {
                alignToPrint(m1!, m2!, scale);
                setM1(null);
                setM2(null);
              }}
            >
              Align cut to print
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/** Production runs: repeat the job, pausing between runs or starting again after a delay. */
function RepeatBox() {
  const cfg = useStore((s) => s.seriesCfg);
  const series = useStore((s) => s.series);
  const [, tick] = useState(0);
  useEffect(() => {
    if (series.kind !== "countdown") return;
    const t = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [series.kind]);
  const set = (p: Partial<typeof cfg>) => setState({ seriesCfg: { ...cfg, ...p } });
  return (
    <div className="repeat-box">
      <div className="row">
        <Num label="Runs" value={cfg.count} min={1} max={9999} step={1} onChange={(v) => set({ count: Math.max(1, Math.round(v)) })} hint="Run the job this many times — variable text (serials, CSV rows) moves on each run" />
        {cfg.count > 1 && (
          <div style={{ display: "flex", flexDirection: "column", gap: 4, paddingTop: 14 }}>
            <Toggle label="Pause between runs" value={cfg.waitForUser} onChange={(waitForUser) => set({ waitForUser })} hint="Wait for you to load the next piece and press Start next" />
          </div>
        )}
        {cfg.count > 1 && !cfg.waitForUser && <Num label="Delay" unit="s" value={cfg.delayS} min={0} step={1} onChange={(delayS) => set({ delayS })} />}
      </div>
      {series.kind !== "idle" && (
        <div className={`series-banner ${series.kind}`}>
          <span>{describe(series, Date.now())}</span>
          {series.kind !== "running" && (
            <>
              <button className="btn small go" onClick={startJob}>{series.kind === "waiting" ? "Start next" : "Start now"}</button>
              <button className="btn small" onClick={cancelSeries}>End series</button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function CutSelectedToggle() {
  const on = useStore((s) => s.cutSelected);
  const n = useStore((s) => s.selection.length);
  return (
    <div className="cut-selected">
      <Toggle label="Cut selected graphics" value={on} onChange={(cutSelected) => setState({ cutSelected })} hint="Frame, preview and run only what's selected" />
      {on && <span className="muted-text">{n ? `${n} item${n === 1 ? "" : "s"} selected` : "Nothing selected — the whole job runs"}</span>}
    </div>
  );
}

/** Laser pane: which machine, and how to connect to it. */
export function LaserPane() {
  const machine = useStore((s) => s.machine);
  const machines = useStore((s) => s.machines);
  const connected = useStore((s) => s.connected);
  const kind = useStore((s) => s.connKind);
  const address = useStore((s) => s.address);
  const status = useStore((s) => s.status);
  const progress = useStore((s) => s.progress);
  const simSpeed = useStore((s) => s.simSpeed);
  const units = useStore((s) => s.units);
  const [ports, setPorts] = useState<{ name: string; desc: string }[]>([]);
  // the IP address to go back to after trying USB (xTool galvos)
  const [netIp, setNetIp] = useState("");
  useEffect(() => setNetIp(isUsbAddress(machine?.address) ? "" : machine?.address ?? ""), [machine?.id]);
  const xt = machine?.controller === "xtool" ? machine.family : "";
  // connection types this machine supports
  const kinds = connKindsFor(machine);
  // each laser remembers how it connects: load that when switching lasers
  useEffect(() => {
    if (connected || !machine) return;
    const k = kinds.some(([x]) => x === machine.connKind) ? machine.connKind! : kinds[0][0];
    setState({ connKind: k, address: k === machine.connKind ? machine.address ?? "" : "" });
  }, [machine?.id, machine?.fileOnly]);
  /** change the connection, and remember it on the laser */
  const setConn = (p: { connKind?: ConnKind; address?: string }) => {
    setState(p);
    if (machine) patchMachine({ connKind: p.connKind ?? kind, address: p.address ?? address });
  };

  const refreshPorts = () => api.listPorts().then((p) => {
    setPorts(p);
    if (!address && p[0] && kind === "serial") setConn({ address: p[0].name });
  }).catch(() => {});
  useEffect(() => { if (kind === "serial") refreshPorts(); }, [kind]);


  return (
    <>
      <Section>
        <label className="field">
          <span className="field-label">Laser</span>
          <select
            className="machine-select"
            value={machine?.id ?? ""}
            disabled={connected}
            onChange={(e) => {
              setState({ machine: machines.find((m) => m.id === e.target.value) ?? null, output: null });
            }}
            title="Your lasers (add one with Add laser…)"
          >
            {!machines.length && <option value="">No lasers yet</option>}
            {machines.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </label>
        <div className="row machine-actions">
          <button className="btn small" disabled={!machine} onClick={openMachineSettings} title="Device settings: work area, origin, max power, speed… (⇧⌘,)">
            <MenuIcon id="app.settings" size={14} />
            Device Settings…
          </button>
          <button className="btn small" onClick={openNewMachine} title="Add a laser: find it on USB, pick it by model, import a LightBurn file or set it up yourself">Add laser…</button>
        </div>
        {machine && (
          <div className="machine-facts">
            <span className={`badge k-${machine.kind}`}>{KIND_LABEL[machine.kind]}</span>
            <span>{machine.motion === "galvo" ? "Galvo" : "Gantry"}</span>
            <span>{fmtSizeU(machine.bedW, machine.bedH, units)}</span>
            <span>{machine.watts} W</span>
          </div>
        )}
        {xt === "xtool-d" && (
          <>
            <label className="toggle" title="Home the head (M28) before every job and frame, and place the design in absolute bed coordinates">
              <input type="checkbox" checked={machine!.homeFirst} disabled={connected && !!progress?.running} onChange={(e) => patchMachine({ homeFirst: e.target.checked })} />
              <span>Home before each job</span>
            </label>
            <div className="muted-text">
              {machine!.homeFirst
                ? "Designs are placed by their position on the bed."
                : "The top-left corner of the on-screen work area is wherever the head is when you press Start or Frame — position the head (or its red cross) first, as in xTool Creative Space."}
            </div>
          </>
        )}
        {xt === "xtool-s1" && <div className="muted-text">S1 over USB is experimental: the start sequence comes from xTool's LightBurn setup. Try a low-power test first.</div>}
        {machine?.controller === "grbl" && (
          <label className="toggle" title="Send curves as G2/G3 arcs instead of many short lines — smaller files and smoother motion. Turn off for controllers that don't support arcs.">
            <input
              type="checkbox"
              checked={machine.arcFitting}
              disabled={connected && !!progress?.running}
              onChange={(e) => patchMachine({ arcFitting: e.target.checked })}
            />
            <span>Arc output (G2/G3)</span>
          </label>
        )}
      </Section>

      <Section title="Connection" right={<span className={`conn-dot ${connected ? "on" : ""}`}>{connected ? status?.state ?? "Connected" : "Offline"}</span>}>
        {kinds.length > 1 && (
          <Segmented<ConnKind>
            value={kind}
            onChange={(k) => !connected && setConn({ connKind: k, address: k === machine?.connKind ? machine?.address ?? "" : "" })}
            options={kinds}
          />
        )}
        {kind === "serial" && (
          <div className="row">
            <select className="grow" value={address} disabled={connected} onChange={(e) => setConn({ address: e.target.value })}>
              {!ports.length && <option value="">No serial ports found</option>}
              {ports.map((p) => <option key={p.name} value={p.name}>{p.name}{p.desc ? ` — ${p.desc}` : ""}</option>)}
            </select>
            <button className="icon-btn" title="Rescan ports" onClick={refreshPorts}>↻</button>
          </div>
        )}
        {kind === "xtool-wifi" && (
          <>
            <input className="wide" placeholder="Machine IP address, e.g. 192.168.1.42" value={address} disabled={connected} onChange={(e) => setConn({ address: e.target.value })} />
            <div className="muted-text">Find it in xTool Creative Space's device info or your router. To test without hardware run <code>npm run virtual-xtool</code> and use 127.0.0.1:8080.</div>
          </>
        )}
        {kind === "xtool-v2" && linksFor(machine).usb && (
          <Segmented<"net" | "usb">
            value={isUsbAddress(address) ? "usb" : "net"}
            onChange={(v) => {
              if (connected) return;
              if (v === "usb") { if (!isUsbAddress(address)) setNetIp(address); setConn({ address: USB_ADDRESS }); }
              else setConn({ address: netIp });
            }}
            options={[["net", "Wi-Fi / Ethernet"], ["usb", "USB"]]}
          />
        )}
        {kind === "xtool-v2" && (isUsbAddress(address)
          ? <div className="muted-text">PiLight finds the laser on its USB cable when connecting.</div>
          : <input className="wide" placeholder="Machine IP address, e.g. 192.168.3.60" value={address} disabled={connected} onChange={(e) => setConn({ address: e.target.value })} />)}
        {kind === "serial" && xt && <div className="muted-text">USB baud rate {machine!.baud.toLocaleString()} · lines are sent one at a time and the job stops if the machine stops answering.</div>}
        {kind === "tcp" && (
          <input className="wide" placeholder="host:port (e.g. 192.168.1.50:23)" value={address} disabled={connected} onChange={(e) => setConn({ address: e.target.value })} />
        )}
        {kind === "virtual" && (
          <div className="sim-speed">
            <span>Sim speed</span>
            <input
              type="range" min={0} max={3} step={0.01}
              value={Math.log10(simSpeed)}
              onChange={(e) => {
                const v = Math.round(10 ** parseFloat(e.target.value));
                setState({ simSpeed: v });
                api.setSimSpeed(v).catch(() => {});
              }}
            />
            <b>{simSpeed}×</b>
          </div>
        )}
        {kind === "file" ? (
          <>
            <div className="muted-text">
              This laser takes jobs as a G-code file{machine?.maker ? ` (send it with ${machine.maker}'s app, or copy it to the laser's card or USB stick)` : " (send it with the maker's app, or copy it to the laser's card)"}. The maker's start and end code are added for you.
            </div>
            <button className="btn wide primary" onClick={exportMachineFile}>Save G-code file…</button>
          </>
        ) : (
          <>
            <button className={`btn wide ${connected ? "" : "primary"}`} onClick={connected ? disconnectLaser : connectLaser}>
              {connected ? "Disconnect" : "Connect"}
            </button>
            {!connected && kind !== "virtual" && (
              <button className="link-btn conn-trouble" onClick={() => openLaserTest()} title="Walk through connecting, framing and a tiny test burn, and send a report">Laser won't connect? Test it…</button>
            )}
          </>
        )}
        {connected && status && status.hasPos && (
          <div className="pos-readout">
            <div title={`Machine coordinates (${units})`}><em>X</em>{units === "in" ? (status.mx / 25.4).toFixed(3) : status.mx.toFixed(2)}</div>
            <div title={`Machine coordinates (${units})`}><em>Y</em>{units === "in" ? (status.my / 25.4).toFixed(3) : status.my.toFixed(2)}</div>
            <div><em>F</em>{Math.round(status.feed)}</div>
            <div><em>S</em>{Math.round(status.s)}</div>
          </div>
        )}
      </Section>

    </>
  );
}

/** Move pane: jog the head and home it. */
export function MovePane() {
  const machine = useStore((s) => s.machine);
  const connected = useStore((s) => s.connected);
  const units = useStore((s) => s.units);
  const status = useStore((s) => s.status);
  const [step, setStep] = useState(10);
  useEffect(() => setStep(units === "in" ? 25.4 : 10), [units]);
  const jogFeed = Math.min(machine?.maxRate ?? 3000, 3000);
  const hasPos = connected && status?.hasPos;
  const fmtPos = (v: number) => (units === "in" ? `${(v / 25.4).toFixed(3)} in` : `${v.toFixed(2)} mm`);
  // a galvo steers the beam with mirrors: there's no head to jog or home
  const galvo = machine?.motion === "galvo";
  return (
    <div className={galvo ? "pane-off" : undefined}>
      {galvo && <div className="pane-note muted-text">Galvo lasers have no moving head to jog or home. Use Frame to see where a job will go.</div>}
      <fieldset disabled={galvo} className="pane-fieldset">
      <Section title="Move">
        <div className="pos-current">
          <div className="pos-xy">
            <span title="The head's current position on the bed"><em>X</em>{hasPos ? fmtPos(status!.x) : "—"}</span>
            <span title="The head's current position on the bed"><em>Y</em>{hasPos ? fmtPos(status!.y) : "—"}</span>
          </div>
          <button
            className="btn small"
            disabled={!connected}
            title="Ask the laser where the head is now"
            onClick={() => api.realtime(0x3f).catch(() => {})}
          >
            Load from laser
          </button>
        </div>
        <div className="jog">
          <div className="jog-pad">
            <span />
            <button disabled={!connected} onClick={() => jog(0, -1, step, jogFeed)}>▲</button>
            <span />
            <button disabled={!connected} onClick={() => jog(-1, 0, step, jogFeed)}>◀</button>
            <button disabled={!connected} onClick={home} title="Home ($H)">⌂</button>
            <button disabled={!connected} onClick={() => jog(1, 0, step, jogFeed)}>▶</button>
            <span />
            <button disabled={!connected} onClick={() => jog(0, 1, step, jogFeed)}>▼</button>
            <span />
          </div>
          <div className="jog-steps">
            {(units === "in" ? [[0.254, "0.01 in"], [2.54, "0.1 in"], [25.4, "1 in"], [50.8, "2 in"]] as const : [[0.1, "0.1 mm"], [1, "1 mm"], [10, "10 mm"], [50, "50 mm"]] as const).map(([s, l]) => (
              <button key={l} className={Math.abs(s - step) < 1e-9 ? "on" : ""} onClick={() => setStep(s)}>{l}</button>
            ))}
          </div>
        </div>
      </Section>
      </fieldset>
    </div>
  );
}

/** Job pane: where it starts, repeats, frame / start / pause / stop and progress. */
/** Material height for lasers that focus themselves (xTool X1 …): typed in, or measured with the red dot. */
function MaterialHeightBox() {
  const height = useStore((s) => s.materialHeight);
  const measuring = useStore((s) => s.measuring);
  const picking = useStore((s) => s.heightPicking);
  const hasMeasure = useStore((s) => canMeasureHeight(s));
  const galvoMeasure = useStore((s) => s.machine?.motion === "galvo");
  const canMeasure = useStore((s) => s.connected && s.connKind === "xtool-v2" && !s.progress?.running);
  return (
    <div className="material-height">
      <div className="material-height-row">
        <Num label="Height" unit="mm" value={height} min={0} max={80} step={0.5} digits={1} onChange={setMaterialHeight}
          hint="How thick the material is. The laser adjusts its focus for this thickness." />
        {hasMeasure && (
          <button className={picking ? "btn small primary" : "btn small"} disabled={!canMeasure || measuring} onClick={picking ? cancelHeightPick : startHeightPick}
            title={picking ? "Click on the design where the material should be measured (Esc or Measure again to cancel)" : galvoMeasure ? "Measure the material and focus (at the centre of the field)" : "Measure the material with the laser's red dot: then click on the design where"}>
            Measure
          </button>
        )}
      </div>
    </div>
  );
}

export function JobPane() {
  const machine = useStore((s) => s.machine);
  const connected = useStore((s) => s.connected);
  const progress = useStore((s) => s.progress);
  const frameMode = useStore((s) => s.frameMode);
  const hasVar = useStore((s) => hasVariableText(s.doc));
  const [paused, setPaused] = useState(false);
  const running = !!progress?.running;
  const pct = progress && progress.total ? (progress.acked / progress.total) * 100 : 0;
  // xTool network lasers pause from PiLight but only go on from their own button
  const buttonResumes = useStore((s) => s.connKind === "xtool-v2");
  const uploading = useStore((s) => !!s.upload);
  const autoFocus = useStore((s) => canAutoFocus(s));
  const focusing = useStore((s) => s.measuring);
  const held = useStore((s) => s.status?.state === "Hold");
  const out = useStore((s) => s.output);
  const fresh = useStore((s) => s.output != null && s.outputFor === s.doc);
  const toFile = useStore((s) => s.connKind === "file" && !s.connected);
  return (
      <Section>
        <div className="job-estimate" title="How long the job should take on this machine, from its speeds and acceleration">
          <span>Estimated time</span>
          <b>{out ? fmtTime(out.stats.timeS) : "—"}</b>
          {out && !fresh && <i>updating…</i>}
        </div>
        {machine && <StartFromBox />}
        {machine && setsOwnFocus() && <MaterialHeightBox />}
        {hasVar && <VariableTextBox />}
        <CutSelectedToggle />
        <RepeatBox />
        {toFile && (
          <div className="job-buttons">
            <button className="btn go" onClick={exportMachineFile} title="Write the job, with the laser's own start and end code, to a G-code file">Save G-code file…</button>
          </div>
        )}
        {!toFile && <div className="job-buttons">
          {autoFocus && (
            <button className="btn" disabled={!connected || running || focusing} onClick={focusLaser} title="Set the head to the best height for the material under the left red dot (laser off)">
              {focusing ? <><span className="spinner" />Focusing…</> : "Focus"}
            </button>
          )}
          <span className="frame-split">
            <button className="btn" disabled={!connected || running} onClick={frameJob} title={frameMode === "outline" ? "Trace the outline round everything that burns, laser off" : "Trace the job's bounding box, laser off"}>
              Frame
            </button>
            <button
              className="btn frame-mode"
              title={frameMode === "outline" ? "Framing the outline (rubber band) — click for the box" : "Framing the box — click to frame the outline round what burns (rubber band)"}
              onClick={() => setState({ frameMode: frameMode === "outline" ? "box" : "outline" })}
            >
              {frameMode === "outline" ? "⬠" : "▭"}
            </button>
          </span>
          <button className="btn go" disabled={!connected || running || uploading} onClick={startJob}>{uploading ? <><span className="spinner" />Sending…</> : "Start"}</button>
          {buttonResumes ? (
            <button className="btn" disabled={!running || held} onClick={() => void api.realtime(0x21)} title={held ? "Press the button on the laser to carry on (lid closed)" : "Pause the job; carry on with the laser's button"}>{held ? "Paused" : "Pause"}</button>
          ) : (
            <button className="btn" disabled={!running} onClick={() => { setPaused(!paused); pauseResume(); }}>{paused ? "Resume" : "Pause"}</button>
          )}
          <button className="btn danger" disabled={!connected} onClick={() => { setPaused(false); stopLaser(); }}>Stop</button>
        </div>}
        {progress && (
          <div className="progress">
            <div className="bar"><div style={{ width: `${pct}%` }} /></div>
            <div className="progress-text">
              {!running ? (progress.acked >= progress.total ? "Finished" : "Stopped") : progress.byTime ? `About ${Math.round(pct)}%` : progress.acked >= progress.total ? "Finishing — last moves in the machine's buffer" : `${progress.acked.toLocaleString()} / ${progress.total.toLocaleString()} lines`}
              {" · "}{timing(progress.elapsedS, progress.estimateS || out?.stats.timeS || 0, running)}
              {progress.errors ? <b className="err"> · {progress.errors} errors</b> : null}
            </div>
          </div>
        )}
      </Section>
  );
}

export function PrintCutPane() {
  return (
    <Section title="Print & Cut">
      <PrintCutBox />
    </Section>
  );
}
export function RotaryPane() {
  const machine = useStore((s) => s.machine);
  return machine?.motion === "gantry" ? <RotaryPanel /> : <div className="muted-text pane-note">Rotary attachments work on gantry machines; this machine is a galvo.</div>;
}
export { CameraPanel as CameraPane, JobHistory as HistoryPane, ConsoleBox as ConsolePane };

const RESULT: Record<JobResult, [string, string]> = {
  running: ["Running", "run"],
  finished: ["Done", "ok"],
  stopped: ["Stopped", "warn"],
  errors: ["Errors", "err"],
  unknown: ["No report", "warn"],
};

/** Every job sent to a laser: estimate vs actual, how it ended; CSV export. */
function JobHistory() {
  const [jobs, setJobs] = useState<JobRecord[]>(jobList());
  const [open, setOpen] = useState(false);
  useEffect(() => onJobs(() => setJobs([...jobList()])), []);
  const done = jobs.filter((j) => j.actualS != null);
  const total = done.reduce((t, j) => t + (j.actualS ?? 0), 0);
  const ratio = done.length ? done.reduce((t, j) => t + (j.actualS ?? 0), 0) / Math.max(1, done.reduce((t, j) => t + j.estimateS, 0)) : null;
  const shown = open ? jobs.slice(0, 50) : jobs.slice(0, 3);
  return (
    <Section
      title="History"
      right={jobs.length ? <button className="link-btn" onClick={() => setOpen(!open)}>{open ? "Less" : `All ${jobs.length}`}</button> : undefined}
    >
      {!jobs.length ? (
        <div className="muted-text">Jobs you run are listed here, with how long they really took.</div>
      ) : (
        <>
          <div className="job-history">
            {shown.map((j) => (
              <div key={j.id} className="job-row" title={`${j.machine} · ${j.connection} · ${j.layers.join(", ")} · ${(j.cutMm / 1000).toFixed(2)} m burned`}>
                <span className="job-when">{new Date(j.startedAt).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</span>
                <span className="job-name">{j.project}</span>
                <span className="job-time">{j.actualS != null ? fmtTime(j.actualS) : "—"}<em> / est {fmtTime(j.estimateS)}</em></span>
                <span className={`job-result ${RESULT[j.result][1]}`}>{RESULT[j.result][0]}</span>
              </div>
            ))}
          </div>
          <div className="muted-text">
            {done.length} job{done.length === 1 ? "" : "s"} · {fmtTime(total)} of laser time
            {ratio != null && done.length >= 3 ? ` · jobs take ${Math.round(ratio * 100)} % of the estimate` : ""}
          </div>
          {open && (
            <div className="row">
              <button
                className="btn small"
                onClick={async () => {
                  const path = await save({ filters: [{ name: "CSV", extensions: ["csv"] }], defaultPath: "laser-jobs.csv" });
                  if (path) {
                    await api.writeText(path, jobsCsv(jobs));
                    toast(`Exported ${jobs.length} jobs.`);
                  }
                }}
              >
                Export CSV…
              </button>
              <span className="spacer" />
              <button className="btn small" onClick={async () => { if (await ask("Clear the job history?", { title: "History", kind: "warning" })) clearJobs(); }}>Clear</button>
            </div>
          )}
        </>
      )}
    </Section>
  );
}

/** One-click buttons that send the user's own G-code. */
function MacroBar() {
  const connected = useStore((s) => s.connected);
  const [macros, setMacros] = useState<Macro[]>([]);
  const [editing, setEditing] = useState<Macro | null>(null);
  useEffect(() => { loadMacros().then(setMacros); }, []);
  const store = (list: Macro[]) => { setMacros(list); saveMacros(list); };
  const run = async (m: Macro) => {
    for (const line of macroLines(m.gcode)) {
      try {
        await api.sendLine(line);
      } catch (e) {
        toast(`Macro “${m.name}” stopped at ${line}: ${e}`, "error");
        return;
      }
    }
  };
  return (
    <div className="macros">
      <div className="macro-buttons">
        {macros.map((m) => (
          <button
            key={m.id}
            className="btn small"
            disabled={!connected}
            title={`${macroLines(m.gcode).join(" · ")}\nRight-click to edit`}
            onClick={() => run(m)}
            onContextMenu={(e) => { e.preventDefault(); setEditing(m); }}
          >
            {m.name}
          </button>
        ))}
        <button className="btn small ghost" title="Add a macro" onClick={() => setEditing({ id: newMacroId(), name: "", gcode: "" })}>＋</button>
      </div>
      {editing && (
        <div className="macro-editor sub-box">
          <input placeholder="Button name" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
          <textarea className="mono" rows={4} placeholder={"One command per line, e.g.\nG90\nG0 X0 Y0 F3000 ; park"} value={editing.gcode} onChange={(e) => setEditing({ ...editing, gcode: e.target.value })} />
          <div className="row">
            {macros.some((m) => m.id === editing.id) && (
              <button className="btn small danger" onClick={() => { store(macros.filter((m) => m.id !== editing.id)); setEditing(null); }}>Delete</button>
            )}
            <span className="spacer" />
            <button className="btn small" onClick={() => setEditing(null)}>Cancel</button>
            <button
              className="btn small primary"
              disabled={!editing.name.trim() || !macroLines(editing.gcode).length}
              onClick={() => {
                const m = { ...editing, name: editing.name.trim() };
                store(macros.some((x) => x.id === m.id) ? macros.map((x) => (x.id === m.id ? m : x)) : [...macros, m]);
                setEditing(null);
              }}
            >
              Save
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function ConsoleBox() {
  const lines = useStore((s) => s.console);
  const connected = useStore((s) => s.connected);
  const [cmd, setCmd] = useState("");
  // ↑ / ↓ walk back through what was sent (newest last), like a terminal
  const history = useRef<string[]>([]);
  const at = useRef(-1);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollTo(0, box.current.scrollHeight); }, [lines]);
  return (
    <Section title="Console" className="console-section">
      <MacroBar />
      <div
        className="console"
        ref={box}
        tabIndex={-1}
        onContextMenu={(e) => {
          e.preventDefault();
          if (box.current) showConsoleMenu(box.current, clearConsole).catch(() => {});
        }}
      >
        {lines.map((l, i) => (
          <div key={i} className={`c-${l.dir}`}>{l.dir === "tx" ? "› " : ""}{l.text}</div>
        ))}
      </div>
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault();
          if (!cmd.trim()) return;
          api.sendLine(cmd.trim()).catch(() => {});
          const h = history.current;
          if (h[h.length - 1] !== cmd.trim()) h.push(cmd.trim());
          if (h.length > 100) h.shift();
          at.current = -1;
          setCmd("");
        }}
      >
        <input
          className="grow mono"
          placeholder={connected ? "Send command ($$, $I, G0 X10…) · ↑ for history" : "Connect to send commands"}
          disabled={!connected}
          value={cmd}
          onChange={(e) => setCmd(e.target.value)}
          onKeyDown={(e) => {
            const h = history.current;
            if (!h.length || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
            e.preventDefault();
            let i = at.current < 0 ? h.length : at.current;
            i = e.key === "ArrowUp" ? Math.max(0, i - 1) : i + 1;
            if (i >= h.length) {
              at.current = -1;
              setCmd("");
            } else {
              at.current = i;
              setCmd(h[i]);
            }
          }}
        />
        <button type="button" className="btn small" title="Clear the console" disabled={!lines.length} onClick={() => clearConsole()}>
          Clear
        </button>
      </form>
    </Section>
  );
}
