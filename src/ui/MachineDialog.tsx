// Machine Settings: add, duplicate, edit and delete machines; fill the GRBL
// numbers straight from the controller's `$$` settings.
import { useEffect, useState } from "react";
import { ask } from "@tauri-apps/plugin-dialog";
import { api } from "../lib/api";
import { getState, setState, toast, useStore } from "../lib/store";
import { deleteMachine, isCustom, newMachineId, resetMachine, saveMachine } from "../lib/machineSettings";
import { machineFromDollars, parseDollars } from "../lib/grblSettings";
import type { GcodeBlocks, Controller, LaserKind, Machine } from "../lib/types";
import { Num, Segmented, Select, Toggle } from "./fields";

/** Ask the connected GRBL controller for `$$` and collect the replies for a moment. */
async function readDollars(): Promise<Record<number, number>> {
  const before = getState().console.length;
  await api.sendLine("$$");
  await new Promise((r) => setTimeout(r, 1200));
  const lines = getState().console.slice(before).filter((m) => m.dir === "rx").map((m) => m.text);
  return parseDollars(lines);
}

export function MachineDialog() {
  const draft = useStore((s) => s.machineDraft);
  const connected = useStore((s) => s.connected);
  const [m, setM] = useState<Machine | null>(draft);
  const [reading, setReading] = useState(false);
  const [notes, setNotes] = useState<string[]>([]);
  const [tab, setTab] = useState<"machine" | "motion">("machine");
  useEffect(() => {
    setM(draft);
    setNotes([]);
  }, [draft]);
  if (!draft || !m) return null;
  const close = () => setState({ machineDraft: null });
  const up = (p: Partial<Machine>) => setM({ ...m, ...p });
  const custom = isCustom(m.id);
  const isNew = !getState().machines.some((x) => x.id === m.id);
  const grbl = m.controller === "grbl";

  const readController = async () => {
    setReading(true);
    try {
      const r = machineFromDollars(await readDollars());
      if (!r.found.length) {
        setNotes(["The controller didn't report any settings. Is it a GRBL controller, and idle?"]);
      } else {
        up(r.patch);
        setNotes([`Read ${r.found.join(", ")}.`, ...r.warnings]);
      }
    } catch (e) {
      setNotes([`Couldn't read the settings: ${e}`]);
    } finally {
      setReading(false);
    }
  };

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal machine-dialog">
        <header>
          <h2>{isNew ? "New device" : "Device settings"}</h2>
          <span className="muted-text">{custom ? "Your machine" : "Built-in profile — your changes are kept on top of it"}</span>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="prefs-panel">
          <nav className="prefs-tabs">
            {([["machine", "Machine & Work Area"], ["motion", "Motion & Power"]] as const).map(([t, label]) => (
              <button key={t} className={tab === t ? "on" : ""} onClick={() => setTab(t)}>{label}</button>
            ))}
          </nav>
          <div className="prefs-body">
            {tab === "machine" ? (
              <>
                <div className="prefs-col">
                  <section>
                    <h3>Machine</h3>
          <label className="field">
            <span className="field-label">Name</span>
            <input value={m.name} onChange={(e) => up({ name: e.target.value })} />
          </label>
          <div className="grid2">
            <Select<LaserKind> label="Laser" value={m.kind} onChange={(kind) => up({ kind })} options={[["diode", "Diode"], ["co2", "CO2"], ["fiber", "Fiber"], ["mopa", "MOPA fiber"], ["uv", "UV"]]} />
            <Select<Machine["motion"]> label="Motion" value={m.motion} onChange={(motion) => up({ motion })} options={[["gantry", "Gantry (XY)"], ["galvo", "Galvo (scan head)"]]} />
            <Select<Controller> label="Controller" value={m.controller} onChange={(controller) => up({ controller })} options={[["grbl", "GRBL / grblHAL"], ["xtool", "xTool"], ["ruida", "Ruida (planned)"], ["bjjcz", "BJJCZ / EZCAD (planned)"]]} />
            <Num label="Laser power" unit="W" value={m.watts} min={0.1} step={1} onChange={(watts) => up({ watts })} hint="Optical output — used by the simulator and for reference" />
          </div>

                  </section>
                </div>
                <div className="prefs-col">
                  <section>
                    <h3>Work area</h3>
          <div className="grid2">
            <Num label="Width" unit="mm" value={m.bedW} min={1} step={10} onChange={(bedW) => up({ bedW })} />
            <Num label="Height" unit="mm" value={m.bedH} min={1} step={10} onChange={(bedH) => up({ bedH })} />
          </div>
          <div className="field">
            <span className="field-label">Origin (where X0 Y0 is)</span>
            <Segmented<Machine["origin"]> value={m.origin} onChange={(origin) => up({ origin })} options={[["rearLeft", "Rear left"], ["frontLeft", "Front left"], ["center", "Centre"]]} />
          </div>

                  </section>
                  <section>
                    <h3>Z axis</h3>
          <div className="row">
            <Toggle label="Motorised Z (head or bed)" value={m.zAxis} onChange={(zAxis) => up({ zAxis })} hint="Lets layers set a focus offset and step down each pass. Moves are relative to wherever focus is when the job starts" />
            {m.zAxis && <Toggle label="Reverse Z" value={m.zReverse} onChange={(zReverse) => up({ zReverse })} hint="Turn on if going deeper into the material is +Z on this machine (the bed moves up), rather than −Z (the head moves down)" />}
          </div>
          <Num label="Max height (optional)" unit="mm" value={m.maxHeight ?? 0} min={0} step={5} onChange={(maxHeight) => up({ maxHeight })} hint="Tallest object that fits under the head; 0 if it doesn't matter" />
                  </section>
                  <section>
                    <h3>Features</h3>
          <Toggle label="Auto focus" value={!!m.autoFocus} onChange={(autoFocus) => up({ autoFocus })} hint="The laser can measure and set its own focus" />
          <Toggle label="Camera" value={!!m.camera} onChange={(camera) => up({ camera })} hint="It has a built-in or add-on camera for placing designs" />
          <Toggle label="Home when connected" value={!!m.homeOnConnect} onChange={(homeOnConnect) => up({ homeOnConnect })} hint="PiLight homes the head as soon as it connects (needs limit switches)" />
          {m.maker && <div className="muted-text">{m.maker} {m.model}</div>}

                  </section>
                </div>
              </>
            ) : (
              <>
                <div className="prefs-col">
                  <section>
                    <h3>Motion &amp; power</h3>
          <div className="grid2">
            <Num label="Max power value" value={m.sMax} min={1} step={1} onChange={(sMax) => up({ sMax: Math.round(sMax) })} hint="The S value that means 100 % — GRBL's $30 (often 1000, or 255)" />
            <Num label="Max speed" value={m.maxRate} min={1} step={100} onChange={(maxRate) => up({ maxRate })} hint="mm/min — used for travel moves and time estimates ($110/$111)" />
            <Num label="Acceleration" value={m.accel} min={1} step={100} onChange={(accel) => up({ accel })} hint="mm/s² — for time estimates ($120/$121)" />
            <Num label="Beam spot" unit="mm" value={m.spot} min={0.01} step={0.01} onChange={(spot) => up({ spot })} hint="Burned line width, for the simulator and default line intervals" />
          </div>
                  </section>
                  {grbl && <GcodeSection m={m} up={up} />}
                </div>
                <div className="prefs-col">
                  <section>
                    <h3>Controller</h3>
                    {!grbl && <div className="muted-text">This machine's driver handles its own connection settings.</div>}
          {grbl && (
            <>
              <div className="grid2">
                <Select<string> label="Baud rate" value={String(m.baud)} onChange={(b) => up({ baud: Number(b) })} options={[["115200", "115200"], ["250000", "250000"], ["57600", "57600"], ["9600", "9600"]]} />
                <div style={{ display: "flex", flexDirection: "column", gap: 4, paddingTop: 14 }}>
                  <Toggle label="Dynamic power (M4)" value={m.dynamicPower} onChange={(dynamicPower) => up({ dynamicPower })} hint="Power follows speed through corners — best for engraving. Off = constant power (M3)" />
                  <Toggle label="Arcs as G2/G3" value={m.arcFitting} onChange={(arcFitting) => up({ arcFitting })} hint="Smaller files and smoother curves on controllers that handle arcs well" />
                </div>
              </div>
              <div className="row">
                <button className="btn small" disabled={!connected || reading} onClick={readController} title="Send $$ and fill in the work area, max power, speed and acceleration">
                  {reading ? "Reading…" : "Read from controller ($$)"}
                </button>
                {!connected && <span className="muted-text">Connect first (the virtual laser works too).</span>}
              </div>
            </>
          )}
          {notes.map((n, i) => (
            <div key={i} className={i === 0 ? "muted-text" : "warning"}>{n}</div>
          ))}
                  </section>
                </div>
              </>
            )}
          </div>
        </div>
        <footer>
          {!isNew && (
            <button
              className="btn danger"
              title="Take this laser off your list (its material settings are kept)"
              onClick={async () => {
                if (await ask(`Remove “${m.name}” from your lasers? Its material library settings are kept.`, { title: "Remove laser", kind: "warning" })) {
                  deleteMachine(m.id);
                  close();
                }
              }}
            >
              Remove
            </button>
          )}
          {!isNew && !custom && (
            <button className="btn" onClick={() => { const p = resetMachine(m.id); if (p) setM(p); toast("Back to the built-in settings."); }}>
              Reset to defaults
            </button>
          )}
          {!isNew && (
            <button className="btn" onClick={() => setM({ ...m, id: newMachineId(), name: `${m.name} (copy)` })} title="Start a new machine from these settings">
              Duplicate
            </button>
          )}
          <span className="spacer" />
          <button className="btn" onClick={close}>Cancel</button>
          <button
            className="btn primary"
            disabled={!m.name.trim()}
            onClick={() => {
              saveMachine({ ...m, name: m.name.trim() });
              toast(isNew ? `Added “${m.name.trim()}”.` : "Device settings saved.");
              close();
            }}
          >
            {isNew ? "Add machine" : "Save"}
          </button>
        </footer>
      </div>
    </div>
  );
}

/** Edit the current machine. */
export function openMachineSettings() {
  const cur = getState().machine;
  if (cur) setState({ machineDraft: cur });
}

/** Start a new machine, based on the current one. */
export function openNewMachine() {
  setState({ addLaserOpen: true });
}

const NO_BLOCKS: GcodeBlocks = { header: "", start: "", end: "", fireCodes: true, airOn: "", airOff: "" };

/** The maker's own G-code around each job, and whether jobs go out as files. */
function GcodeSection({ m, up }: { m: Machine; up: (p: Partial<Machine>) => void }) {
  const g = { ...NO_BLOCKS, ...m.gcode };
  const set = (p: Partial<GcodeBlocks>) => up({ gcode: { ...g, ...p } });
  const area = (label: string, k: "header" | "start" | "end", hint: string) => (
    <label className="field" title={hint}>
      <span className="field-label">{label}</span>
      <textarea className="mono gcode-block" rows={k === "header" ? 2 : 4} spellCheck={false} value={g[k]} onChange={(e) => set({ [k]: e.target.value })} placeholder="(none)" />
    </label>
  );
  return (
    <section>
      <h3>Custom G-code</h3>
      <div className="muted-text">Filled in from a LightBurn device or manufacturer file. Leave empty for PiLight's usual output.</div>
      {area("File header", "header", "Written at the very top of the file (some firmware reads its comments)")}
      {area("Start of job", "start", "Machine setup, written before the job")}
      {area("End of job", "end", "Written after the job, in place of PiLight's park and M2")}
      <div className="grid2">
        <label className="field" title="Air assist on (empty: M8)">
          <span className="field-label">Air on</span>
          <input className="mono" value={g.airOn} placeholder="M8" onChange={(e) => set({ airOn: e.target.value })} />
        </label>
        <label className="field" title="Air assist off (empty: M9)">
          <span className="field-label">Air off</span>
          <input className="mono" value={g.airOff} placeholder="M9" onChange={(e) => set({ airOff: e.target.value })} />
        </label>
      </div>
      <Toggle label="Laser on/off with M3/M4 and M5" value={g.fireCodes} onChange={(fireCodes) => set({ fireCodes })} hint="Off: the power is only the S value on each move, as some firmware expects" />
      <Toggle
        label="Jobs are saved as files"
        value={!!m.fileOnly}
        onChange={(fileOnly) => up({ fileOnly, connKind: fileOnly ? "file" : m.connKind === "file" ? "virtual" : m.connKind })}
        hint="For lasers that take a G-code file sent with the maker's app or a card, rather than a live connection"
      />
    </section>
  );
}
