// Add a laser: a wizard with four ways in.
//   Find my Laser      scan USB, read the controller          → name
//   By model           manufacturer, model, power             → connection → name
//   LightBurn file     import a .lbdev                        → connection → name
//   Custom             driver, size, focus, camera, homing    → connection → name
import { useEffect, useState, type ReactNode } from "react";
import { open as openFile } from "@tauri-apps/plugin-dialog";
import { api } from "../lib/api";
import { setState, toast, useStore, type ConnKind } from "../lib/store";
import { addSimulator, catalogue, newLaserId, saveMachine } from "../lib/machineSettings";
import { LASER_CATALOG, catalogWith, fromCatalog } from "../lib/laserCatalog";
import { addVendor, loadVendors, parseLbvendor, removeVendorModel, type Vendor } from "../lib/lbvendor";
import { parseLbdev, type LbDevice } from "../lib/lbdev";
import { machineFromDollars, parseDollars } from "../lib/grblSettings";
import { LINK_LABEL, USB_ADDRESS, isIp, isUsbAddress, linkOf, linksFor, type LinkKind } from "../lib/connKinds";
import type { Controller, LaserKind, Machine } from "../lib/types";
import { openLaserTest } from "../lib/actions";
import { Num, Segmented, Toggle } from "./fields";

type Path = "find" | "model" | "lbdev" | "custom";
type Step = "choose" | Path | "trouble" | "connect" | "name";
type Found = Awaited<ReturnType<typeof api.findLasers>>[number];

const KIND_BASE: Record<LaserKind, string> = { diode: "diode-10w", co2: "co2-60w", fiber: "fiber-30w", mopa: "mopa-60w", uv: "uv-5w" };
const ico = (d: string) => (
  <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"><path d={d} /></svg>
);
const PATHS: [Path, string, string, ReactNode][] = [
  ["find", "Find my Laser", "Plug it in by USB and switch it on. PiLight finds it and reads its settings.", ico("M10.5 10.5m-6.5 0a6.5 6.5 0 1 0 13 0a6.5 6.5 0 1 0-13 0M15.5 15.5L21 21M8 10.5h5M10.5 8v5")],
  ["model", "By manufacturer and model", "Pick it from the list of known lasers, such as xTool, or add a maker's .lbvendor file (e.g. Bambu Lab R1).", ico("M4 5h16M4 12h16M4 19h10M18 17l2 2 3-4")],
  ["lbdev", "Import from LightBurn", "Use a LightBurn device file (.lbdev) or manufacturer file (.lbvendor) from LightBurn or the maker.", ico("M12 3v12M7 10l5 5 5-5M4 17v3h16v-3")],
  ["custom", "Set it up myself", "Choose the controller and enter the work area and features.", ico("M4 20h4L19 9l-4-4L4 16zM13 7l4 4")],
];

// the two badges under the ways of adding a laser
const VIRTUAL_ICON = ico("M3 4h18v12H3zM8 20h8M12 16v4M12 7l3 1.5v3L12 13l-3-1.5v-3zM12 10v3M9 8.5l3 1.5 3-1.5");
const STOP_ICON = ico("M8.2 2h7.6L22 8.2v7.6L15.8 22H8.2L2 15.8V8.2zM12 7v6M12 16.5v.5");

export function AddLaserWizard() {
  const open = useStore((s) => s.addLaserOpen);
  const hasLasers = useStore((s) => s.machines.length > 0);
  const [trail, setTrail] = useState<Step[]>(["choose"]);
  const [path, setPath] = useState<Path | null>(null);
  const [draft, setDraft] = useState<Machine | null>(null);
  const [name, setName] = useState("");
  const [testAfter, setTestAfter] = useState(false);
  const machines = useStore((s) => s.machines);
  useEffect(() => {
    if (open) { setTrail(["choose"]); setPath(null); setDraft(null); setName(""); setTestAfter(false); }
  }, [open]);
  if (!open) return null;
  const step = trail[trail.length - 1];
  const go = (s: Step) => setTrail([...trail, s]);
  const back = () => setTrail(trail.length > 1 ? trail.slice(0, -1) : trail);
  const close = () => setState({ addLaserOpen: false });
  const up = (p: Partial<Machine>) => draft && setDraft({ ...draft, ...p });
  const base = (id: string) => catalogue().find((m) => m.id === id) ?? catalogue()[0];
  /** a path has its laser: on to the connection (or straight to the name) */
  const ready = (m: Machine, skipConnection = false) => {
    setDraft(m);
    setName(m.name);
    go(skipConnection ? "name" : "connect");
  };
  const addSim = () => {
    const m = addSimulator();
    setState({ addLaserOpen: false, connKind: "virtual", address: "", connected: false });
    toast(`Added “${m.name}”: its jobs run in the 3D Simulator.`);
  };
  const finish = () => {
    if (!draft || !name.trim()) return;
    const m: Machine = { ...draft, id: newLaserId(), name: name.trim() };
    saveMachine(m);
    setState({ addLaserOpen: false, connKind: m.connKind ?? "virtual", address: m.address ?? "", connected: false });
    toast(`Added “${m.name}”. It's now the selected laser.`);
    if (testAfter && !m.simulator && !m.fileOnly) openLaserTest(m);
  };
  const steps = path === "find" ? ["How", "Find", "Name"] : ["How", "Laser", "Connection", "Name"];
  const at = step === "choose" ? 0 : step === "name" ? steps.length - 1 : step === "connect" ? 2 : 1;

  return (
    <div className="modal-back">
      <div className="modal wizard">
        <header>
          <h2>Add a laser</h2>
          <ol className="wiz-steps">
            {steps.map((s, i) => <li key={s} className={i === at ? "on" : i < at ? "done" : ""}>{s}</li>)}
          </ol>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="wiz-body">
          {step === "choose" && (
            <>
              <p className="wiz-lead">{hasLasers ? "How would you like to add it?" : "Let's set up your first laser. How would you like to add it?"}</p>
              <div className="wiz-paths">
                {PATHS.map(([p, title, text, icon]) => (
                  <button key={p} className="wiz-path" onClick={() => { setPath(p); go(p); }}>
                    {icon}
                    <b>{title}</b>
                    <span>{text}</span>
                  </button>
                ))}
                <button className="wiz-path" onClick={addSim} title="Nothing is burned. Handy before your laser arrives, or to try things out">
                  {VIRTUAL_ICON}
                  <b>Add a virtual laser</b>
                  <span>A laser that runs your jobs in the 3D Simulator, so you can try PiLight without one.</span>
                </button>
                <button className="wiz-path stop" onClick={() => {
                  // no lasers yet: add it first (by model), then test it
                  if (!machines.some((x) => !x.simulator && !x.fileOnly)) { setTestAfter(true); setPath("model"); go("model"); }
                  else go("trouble");
                }}>
                  {STOP_ICON}
                  <b>My laser won't connect</b>
                  <span>Test it step by step. If something doesn't work, PiLight sends a report so it can be fixed.</span>
                </button>
              </div>
            </>
          )}
          {step === "trouble" && (
            <div className="wiz-form">
              <p className="wiz-lead">Which laser? PiLight walks you through connecting, framing and a tiny test burn.</p>
              <div className="wiz-trouble">
                {machines.filter((x) => !x.simulator && !x.fileOnly).map((x) => (
                  <button key={x.id} className="btn" onClick={() => { setState({ addLaserOpen: false }); openLaserTest(x); }}>{x.name}</button>
                ))}
                <button className="btn" onClick={() => { setTestAfter(true); setPath("model"); go("model"); }}>It isn't added yet: add it first</button>
              </div>
            </div>
          )}
          {step === "find" && <FindStep onPick={(m) => ready(m, true)} base={base("diode-10w")} />}
          {step === "model" && <ModelStep onPick={(m) => ready(m)} />}
          {step === "lbdev" && <LbdevStep onPick={(m) => ready(m)} base={base("diode-10w")} />}
          {step === "custom" && <CustomStep onPick={(m) => ready(m)} base={base} />}
          {step === "connect" && draft && <ConnectStep m={draft} up={up} />}
          {step === "name" && draft && (
            <div className="wiz-form">
              <p className="wiz-lead">What would you like to call it?</p>
              <label className="field">
                <span className="field-label">Name</span>
                <input autoFocus value={name} onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && finish()} placeholder="e.g. Workshop diode" />
              </label>
              <div className="muted-text">It's shown in the Laser panel. Change it any time in Device Settings.</div>
              {!draft.simulator && !draft.fileOnly && (
                <label className="toggle" title="Connect, frame and burn a tiny test, step by step. If something doesn't work, the report helps get it fixed">
                  <input type="checkbox" checked={testAfter} onChange={(e) => setTestAfter(e.target.checked)} />
                  <span>Test it step by step after adding (recommended if it's new to PiLight or won't connect)</span>
                </label>
              )}
              <Summary m={draft} />
            </div>
          )}
        </div>
        <footer>
          {trail.length > 1 && <button className="btn" onClick={back}>Back</button>}
          <span className="spacer" />
          <button className="btn" onClick={close}>Cancel</button>
          {step === "connect" && draft && <button className="btn primary" disabled={!connReady(draft)} onClick={() => go("name")}>Next</button>}
          {step === "name" && <button className="btn primary" disabled={!name.trim()} onClick={finish}>Add laser</button>}
        </footer>
      </div>
    </div>
  );
}

/** What the laser will be set up as. */
function Summary({ m }: { m: Machine }) {
  const kind = { diode: "Diode", co2: "CO2", fiber: "Fiber", mopa: "MOPA", uv: "UV" }[m.kind];
  const link = linkOf(m);
  const conn = m.connKind === "virtual" || !m.connKind ? "3D Simulator"
    : m.connKind === "file" ? "Saves a G-code file"
    : m.connKind === "serial" ? `USB ${m.address || "(port chosen when connecting)"}`
    : `${link ? LINK_LABEL[link] : "Network"} ${m.address || "(no IP address yet)"}`;
  const extras = [m.autoFocus && "auto focus", m.camera && "camera", m.homeOnConnect && "homes when connected", m.zAxis && "motorised Z"].filter(Boolean);
  return (
    <div className="wiz-summary">
      <div><span>Laser</span>{kind} {m.watts} W · {m.motion === "galvo" ? "galvo" : "gantry"}</div>
      <div><span>Work area</span>{m.bedW} × {m.bedH} mm{m.maxHeight ? ` · ${m.maxHeight} mm tall` : ""}</div>
      <div><span>Controller</span>{m.controller === "grbl" ? "GRBL" : m.controller === "xtool" ? "xTool" : m.controller === "ruida" ? "Ruida" : "EZCAD"}</div>
      <div><span>Connection</span>{conn}</div>
      {extras.length > 0 && <div><span>Features</span>{extras.join(", ")}</div>}
    </div>
  );
}

// ---------------------------------------------------------------- Find my Laser

function FindStep({ onPick, base }: { onPick: (m: Machine) => void; base: Machine }) {
  const connected = useStore((s) => s.connected);
  const [busy, setBusy] = useState(false);
  const [found, setFound] = useState<Found[] | null>(null);
  const [kind, setKind] = useState<LaserKind>("diode");
  const scan = async () => {
    setBusy(true);
    setFound(null);
    try {
      setFound(await api.findLasers());
    } catch (e) {
      toast(String(e), "error");
    } finally {
      setBusy(false);
    }
  };
  const use = (f: Found) => {
    const d = parseDollars(f.lines);
    const kb = catalogue().find((m) => m.id === KIND_BASE[kind]) ?? base;
    const read = machineFromDollars(d).patch;
    onPick({
      ...kb, ...read, controller: "grbl", family: "", baud: f.baud, connKind: "serial", address: f.port,
      homeOnConnect: d[22] === 1, zAxis: (d[132] ?? 0) > 0, maxHeight: d[132] ?? 0,
      name: f.desc ? `${f.desc}` : `Laser on ${f.port.split("/").pop()}`,
    });
  };
  return (
    <div className="wiz-form">
      <p className="wiz-lead">Plug the laser in by USB, switch it on, then look for it.</p>
      {connected && <div className="warning">PiLight is connected to a laser. Disconnect it first so its port is free.</div>}
      <div className="row">
        <button className="btn primary" disabled={busy || connected} onClick={scan}>{busy ? "Looking…" : found ? "Look again" : "Find my laser"}</button>
        {busy && <span className="muted-text">Checking each USB port; this takes a few seconds.</span>}
      </div>
      {found && !found.length && (
        <div className="muted-text">
          No laser answered. Check it's on and plugged in, and that no other program (LightBurn, the maker's app) has it open, then look again. Lasers that don't speak GRBL over USB (like most xTool models) can be added by model instead.
        </div>
      )}
      {found && found.length > 0 && (
        <>
          <Segmented<LaserKind> value={kind} onChange={setKind} options={[["diode", "Diode"], ["co2", "CO2"], ["fiber", "Fiber"], ["mopa", "MOPA"], ["uv", "UV"]]} />
          <div className="muted-text">The controller can't say what kind of laser it drives: pick the type above, then the laser.</div>
          {found.map((f) => {
            const r = machineFromDollars(parseDollars(f.lines));
            return (
              <button key={f.port} className="wiz-found" onClick={() => use(f)}>
                <b>{f.desc || f.port.split("/").pop()}</b>
                <span>{f.firmware} · {f.port} · {f.baud.toLocaleString()} baud</span>
                {r.found.length > 0 && <span className="muted-text">{r.found.join(" · ")}</span>}
              </button>
            );
          })}
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- by model

function ModelStep({ onPick }: { onPick: (m: Machine) => void }) {
  const [vendors, setVendors] = useState<Vendor[]>([]);
  useEffect(() => { loadVendors().then(setVendors); }, []);
  const makers = catalogWith(vendors);
  const [maker, setMaker] = useState(LASER_CATALOG[0].maker);
  const models = (makers.find((c) => c.maker === maker) ?? makers[0]).models;
  const [mi, setMi] = useState(0);
  const model = models[Math.min(mi, models.length - 1)];
  const [watts, setWatts] = useState<number | undefined>(model.powers[0]);
  useEffect(() => setWatts(model.powers[0]), [maker, mi, model.model]);
  const m = fromCatalog(catalogue(), maker, model, watts);
  const imp = model.imported;

  const importFile = async () => {
    const p = await openFile({ filters: [{ name: "LightBurn manufacturer file", extensions: ["lbvendor"] }] });
    if (!p || Array.isArray(p)) return;
    try {
      const file = p.split(/[\\/]/).pop() ?? p;
      const v = await parseLbvendor(b64bytes(await api.readB64(p)), file);
      const list = addVendor(v);
      setVendors([...list]);
      const ms = catalogWith(list).find((c) => c.maker.toLowerCase() === v.maker.toLowerCase())!;
      setMaker(ms.maker);
      setMi(Math.max(0, ms.models.findIndex((x) => x.model === v.models[0].model && x.imported)));
      toast(`Added ${v.maker}: ${v.models.map((x) => x.model).join(", ")}.`);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };
  const forget = () => {
    setVendors([...removeVendorModel(maker, model.model)]);
    setMi(0);
  };

  return (
    <div className="wiz-form">
      <p className="wiz-lead">Which laser is it?</p>
      <div className="grid2">
        <label className="field">
          <span className="field-label">Manufacturer</span>
          <select value={maker} onChange={(e) => { setMaker(e.target.value); setMi(0); }}>
            {makers.map((c) => <option key={c.maker}>{c.maker}</option>)}
          </select>
        </label>
        <label className="field">
          <span className="field-label">Model</span>
          <select value={Math.min(mi, models.length - 1)} onChange={(e) => setMi(+e.target.value)}>
            {models.map((x, i) => <option key={`${x.model}-${i}`} value={i}>{x.model}</option>)}
          </select>
        </label>
      </div>
      {model.powers.length > 1 && (
        <div className="field">
          <span className="field-label">Laser power (optional: used for the simulator and starting settings)</span>
          <Segmented<string> value={String(watts)} onChange={(v) => setWatts(+v)} options={model.powers.map((p) => [String(p), `${p} W`])} />
        </div>
      )}
      {imp && (
        <div className="wiz-vendor">
          {imp.image && <img src={imp.image} alt="" />}
          <div>
            <div><b>From {imp.file}</b></div>
            <div className="muted-text">Read: {imp.found.join(" · ")}</div>
            <div className="row">
              {imp.supportUrl && <a href={imp.supportUrl} onClick={(e) => { e.preventDefault(); api.openUrl(imp.supportUrl!).catch(() => {}); }}>Maker's support</a>}
              <button className="btn small" onClick={forget} title="Take this model off the list (you can import the file again)">Remove from list</button>
            </div>
          </div>
        </div>
      )}
      {model.note && <div className="warning">{model.note}</div>}
      {m && <Summary m={m} />}
      <div className="row">
        <button className="btn" onClick={importFile} title="A LightBurn manufacturer file (.lbvendor), such as Bambu Lab's for the R1, adds that maker's lasers to this list">
          Add a manufacturer file (.lbvendor)…
        </button>
        <span className="spacer" />
        <button className="btn primary" disabled={!m} onClick={() => m && onPick(m)}>Next</button>
      </div>
    </div>
  );
}

/** base64 → bytes */
function b64bytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// ---------------------------------------------------------------- LightBurn file

function LbdevStep({ onPick, base }: { onPick: (m: Machine) => void; base: Machine }) {
  const [devices, setDevices] = useState<LbDevice[] | null>(null);
  const [pick, setPick] = useState(0);
  const [file, setFile] = useState("");
  const choose = async () => {
    const p = await openFile({ filters: [{ name: "LightBurn device or manufacturer file", extensions: ["lbdev", "lbvendor"] }] });
    if (!p || Array.isArray(p)) return;
    try {
      const fileName = p.split(/[\\/]/).pop() ?? p;
      setDevices(/\.lbvendor$/i.test(p) ? (await parseLbvendor(b64bytes(await api.readB64(p)), fileName)).models : parseLbdev(await api.readText(p)));
      setPick(0);
      setFile(p.split(/[\\/]/).pop() ?? p);
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };
  const d = devices?.[pick];
  const use = () => {
    if (!d) return;
    const kb = catalogue().find((m) => m.id === (d.patch.motion === "galvo" ? "fiber-30w" : "diode-10w")) ?? base;
    onPick({ ...kb, family: "", ...d.patch, name: d.name });
  };
  return (
    <div className="wiz-form">
      <p className="wiz-lead">Choose the LightBurn device file (.lbdev) or manufacturer file (.lbvendor).</p>
      <div className="muted-text">In LightBurn: Devices ▸ select the laser ▸ Export. Laser makers often supply one too.</div>
      <div className="row">
        <button className="btn primary" onClick={choose}>{devices ? "Choose another file…" : "Choose file…"}</button>
        {file && <span className="muted-text">{file}</span>}
      </div>
      {devices && devices.length > 1 && (
        <label className="field">
          <span className="field-label">The file has {devices.length} lasers: which one?</span>
          <select value={pick} onChange={(e) => setPick(+e.target.value)}>
            {devices.map((x, i) => <option key={i} value={i}>{x.name}</option>)}
          </select>
        </label>
      )}
      {d && (
        <div className="wiz-summary">
          <div><span>Read</span>{d.found.join(" · ")}</div>
          {d.notes.map((n) => <div key={n} className="muted-text">{n}</div>)}
        </div>
      )}
      <div className="row"><span className="spacer" /><button className="btn primary" disabled={!d} onClick={use}>Next</button></div>
    </div>
  );
}

// ---------------------------------------------------------------- custom

function CustomStep({ onPick, base }: { onPick: (m: Machine) => void; base: (id: string) => Machine }) {
  const [controller, setController] = useState<Controller>("grbl");
  const [kind, setKind] = useState<LaserKind>("diode");
  const [watts, setWatts] = useState(10);
  const galvo = kind === "fiber" || kind === "mopa" || kind === "uv";
  const [w, setW] = useState(400);
  const [h, setH] = useState(400);
  const [z, setZ] = useState(0);
  const [autoFocus, setAutoFocus] = useState(false);
  const [camera, setCamera] = useState(false);
  const [home, setHome] = useState(false);
  useEffect(() => { if (galvo) { setW(110); setH(110); } else if (w === 110) { setW(400); setH(400); } }, [galvo]);
  const next = () => {
    const b = base(KIND_BASE[kind]);
    onPick({
      ...b, controller, family: controller === "xtool" ? "xtool-d" : "", kind, watts, bedW: w, bedH: h,
      maxHeight: z, zAxis: b.zAxis, autoFocus, camera, homeOnConnect: home,
      name: `My ${kind === "co2" ? "CO2" : kind === "uv" ? "UV" : kind === "mopa" ? "MOPA" : kind[0].toUpperCase() + kind.slice(1)} laser`,
    });
  };
  return (
    <div className="wiz-form">
      <p className="wiz-lead">Tell PiLight about your laser.</p>
      <div className="field">
        <span className="field-label">Controller (driver)</span>
        <select value={controller} onChange={(e) => setController(e.target.value as Controller)}>
          <option value="grbl">GRBL / grblHAL / FluidNC (most diode and hobby lasers)</option>
          <option value="xtool">xTool</option>
          <option value="ruida">Ruida (CO2; driver planned)</option>
          <option value="bjjcz">EZCAD / BJJCZ galvo (driver planned)</option>
        </select>
      </div>
      <div className="field">
        <span className="field-label">Laser type</span>
        <Segmented<LaserKind> value={kind} onChange={setKind} options={[["diode", "Diode"], ["co2", "CO2"], ["fiber", "Fiber"], ["mopa", "MOPA"], ["uv", "UV"]]} />
      </div>
      <div className="grid2">
        <Num label="Power" unit="W" value={watts} min={0.5} step={1} onChange={setWatts} hint="Optical output: used by the simulator and for starting settings" />
        <span />
        <Num label={galvo ? "Field width" : "Work area width"} unit="mm" value={w} min={1} step={10} onChange={setW} />
        <Num label={galvo ? "Field depth" : "Work area depth"} unit="mm" value={h} min={1} step={10} onChange={setH} />
        <Num label="Max height (optional)" unit="mm" value={z} min={0} step={5} onChange={setZ} hint="Tallest object that fits under the head; 0 if it doesn't matter" />
      </div>
      <div className="wiz-toggles">
        <Toggle label="Auto focus" value={autoFocus} onChange={setAutoFocus} hint="The laser can measure and set its own focus" />
        <Toggle label="Camera" value={camera} onChange={setCamera} hint="It has a built-in or add-on camera for placing designs" />
        <Toggle label="Home when connected" value={home} onChange={setHome} hint="PiLight homes the head as soon as it connects (needs limit switches)" />
      </div>
      <div className="row"><span className="spacer" /><button className="btn primary" onClick={next}>Next</button></div>
    </div>
  );
}

// ---------------------------------------------------------------- connection

/** The connection step is filled in enough to go on: a connection is chosen, and a network one has its IP address. */
function connReady(m: Machine): boolean {
  const links = linksFor(m);
  if (!Object.keys(links).length) return true; // virtual or file-only: nothing to choose
  if (!m.link || !links[m.link]) return false;
  return m.link === "usb" || isIp(m.address ?? "");
}

function ConnectStep({ m, up }: { m: Machine; up: (p: Partial<Machine>) => void }) {
  const links = linksFor(m);
  const link = m.link && links[m.link] ? m.link : undefined;
  const [ports, setPorts] = useState<{ name: string; desc: string }[]>([]);
  const [test, setTest] = useState<{ busy?: boolean; ok?: boolean; text: string } | null>(null);
  const scan = () => api.listPorts().then(setPorts).catch(() => setPorts([]));
  // USB as a serial port (GRBL, xTool D1…), or as a network adapter (xTool galvos: found by PiLight)
  const usbPort = link === "usb" && m.connKind === "serial";
  const usbNet = link === "usb" && m.connKind !== "serial";
  useEffect(() => { if (usbPort) scan(); }, [usbPort]);
  // a changed connection makes the last test result stale
  useEffect(() => setTest(null), [link, m.address]);
  // lasers that don't connect get their fixed connection type
  useEffect(() => {
    if (!Object.keys(links).length) up({ connKind: m.fileOnly ? "file" : "virtual", link: undefined, address: "" });
  }, []);
  // the port box keeps what's typed (even empty) while the address drops a default :23
  const [portText, setPortText] = useState((m.address ?? "").split(":")[1] ?? "23");

  // virtual and file-only lasers don't connect: just say what happens
  if (!Object.keys(links).length) {
    return (
      <div className="wiz-form">
        {m.connKind === "file"
          ? <p className="wiz-lead">PiLight saves each job as a G-code file, with the laser's own start and end code, for you to send with {m.maker ? `${m.maker}'s` : "the maker's"} app or copy to the laser.</p>
          : <p className="wiz-lead">This laser runs its jobs in the 3D Simulator.</p>}
        <Summary m={m} />
      </div>
    );
  }

  const choose = (l: LinkKind) => {
    const kind = links[l]!;
    // keep the address when it still fits (a port for USB, an IP address for the network)
    if (l === "usb" && kind !== "serial") return up({ link: l, connKind: kind, address: USB_ADDRESS });
    const keep = (l === "usb") === (m.connKind === "serial") && kind === m.connKind && !isUsbAddress(m.address);
    up({ link: l, connKind: kind, address: keep ? m.address : "" });
  };
  // GRBL over the network: IP address plus port (23 unless set)
  const tcp = m.connKind === "tcp" && link !== "usb";
  const [ip] = (m.address ?? "").split(":");
  const setAddr = (ip: string, port = portText) => up({ address: port && port !== "23" ? `${ip.trim()}:${port}` : ip.trim() });
  const ipBad = !!ip && !isIp(ip);
  const canTest = usbNet || (link === "usb" ? !!m.address : isIp(m.address ?? ""));
  const runTest = async () => {
    setTest({ busy: true, text: usbNet ? "Looking for the laser on USB…" : link === "usb" ? "Asking the laser on " + m.address + "…" : "Looking for the laser at " + ip + "…" });
    try {
      setTest({ ok: true, text: await api.testLink(m.connKind!, m.address ?? "", m) });
    } catch (e) {
      setTest({ ok: false, text: String(e) });
    }
  };

  return (
    <div className="wiz-form">
      <p className="wiz-lead">How is the laser connected?</p>
      <label className="field">
        <span className="field-label">Connection</span>
        <select value={link ?? ""} onChange={(e) => choose(e.target.value as LinkKind)}>
          {!link && <option value="">Choose…</option>}
          {(Object.keys(LINK_LABEL) as LinkKind[]).map((l) => (
            <option key={l} value={l} disabled={!links[l]}>{LINK_LABEL[l]}{links[l] ? "" : " (not on this laser)"}</option>
          ))}
        </select>
      </label>
      {usbNet && (
        <div className="muted-text">Plug the laser into this computer with its USB cable and switch it on. PiLight finds it by itself when connecting.</div>
      )}
      {usbPort && (
        <>
          <label className="field">
            <span className="field-label">USB port</span>
            <div className="row">
              <select className="grow" value={m.address ?? ""} onChange={(e) => up({ address: e.target.value })}>
                <option value="">Choose when connecting</option>
                {ports.map((p) => <option key={p.name} value={p.name}>{p.name}{p.desc ? ` — ${p.desc}` : ""}</option>)}
                {m.address && !ports.some((p) => p.name === m.address) && <option value={m.address}>{m.address}</option>}
              </select>
              <button className="icon-btn" title="Look for ports again" onClick={scan}>↻</button>
            </div>
          </label>
          <div className="muted-text">Plug the laser in and switch it on to see its port. Baud rate {m.baud.toLocaleString()} (change it in Device Settings if needed).</div>
        </>
      )}
      {link && link !== "usb" && (
        <>
          <div className={tcp ? "grid-ip" : ""}>
            <label className="field">
              <span className="field-label">IP address</span>
              <input autoFocus className="wide" placeholder="e.g. 192.168.1.50" value={ip ?? ""} onChange={(e) => setAddr(e.target.value)} />
            </label>
            {tcp && (
              <label className="field">
                <span className="field-label">Port</span>
                <input inputMode="numeric" value={portText} onChange={(e) => { const v = e.target.value.replace(/\D/g, "").slice(0, 5); setPortText(v); setAddr(ip ?? "", v); }} />
              </label>
            )}
          </div>
          {ipBad
            ? <div className="err muted-text">That isn't an IP address: four numbers 0–255 with dots, like 192.168.1.50.</div>
            : <div className="muted-text">
                {m.controller === "xtool" ? "Find it in xTool's app (device info) or your router's list of devices." : "Find it on the laser's screen or in your router's list of devices."}
                {link === "ethernet" ? " Plug the laser into your router or network switch." : " The laser has to be on the same Wi-Fi network as this computer."}
              </div>}
        </>
      )}
      {link && (
        <div className="row link-test">
          <button className="btn" disabled={!canTest || test?.busy} onClick={runTest} title="Check PiLight can reach the laser. Nothing moves or fires">
            {test?.busy ? "Testing…" : "Test link"}
          </button>
          {test && <span className={test.busy ? "muted-text" : test.ok ? "ok" : "err"}>{test.text}</span>}
          {!test && !canTest && <span className="muted-text">{link === "usb" ? "Choose the port to test it." : "Enter the IP address to test it."}</span>}
        </div>
      )}
      <div className="muted-text">You can change this later in the Laser panel if the connection changes.</div>
      <Summary m={m} />
    </div>
  );
}
