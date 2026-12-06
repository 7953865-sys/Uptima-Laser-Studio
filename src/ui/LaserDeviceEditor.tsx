// The Laser Device Editor (docs/PIDEV.md §11): describe a laser PiLight doesn't know as a laser device file
// (.pidev), from scratch, a LightBurn file, another device file, or a laser already set up. It works on device.json
// itself; the driver's settings form comes from its descriptor (pidev/drivers.ts). Saved devices go into Add
// Laser's list like any other, and can be saved as a file to share or ship. In Add Laser it is "Set it up myself";
// File ▸ New Laser Device… and Laser Settings ▸ Edit Device… open it on its own.
import { useEffect, useMemo, useState } from "react";
import { open as openFile } from "@tauri-apps/plugin-dialog";
import { api } from "../lib/api";
import { setState, toast, useStore } from "../lib/store";
import { catalog, rememberMachine } from "../lib/machineSettings";
import { LASER_CATALOG, fromCatalog, xtoolProfileFor } from "../lib/laserCatalog";
import { LIGHTBURN_EXTENSIONS, readLightBurnFile } from "../lib/lbvendor";
import type { LbDevice } from "../lib/lbdev";
import { chooseManufacturerSettings } from "../lib/jczFiles";
import { DRIVERS, LASER_FIELDS, STANDARD_FIELDS, driverById, driverFields, driverOptions, type DriverDescriptor } from "../lib/pidev/drivers";
import { PICTURE_TYPES, checkDevice, deviceModels, readPidev } from "../lib/pidev/load";
import { blankDevice, deviceFromMachine, galvoToDevice, nextVersion, startingProfile, suggestId, type Files } from "../lib/pidev/write";
import type { GalvoSettings, LaserKind, Machine } from "../lib/types";
import type { Installed } from "../lib/pidev/installed";
import { PopSelect, Segmented, Toggle } from "./fields";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;
export interface DevicePackage { json: Json; files: Files }

const KINDS: [LaserKind, string][] = [["diode", "Diode"], ["co2", "CO2"], ["fiber", "Fiber"], ["mopa", "MOPA"], ["uv", "UV"]];
const LINKS: [string, string][] = [["usb", "USB"], ["wifi", "Wi-Fi"], ["ethernet", "Ethernet"], ["file", "Saved G-code file"]];
const STEPS = [["start", "Start from"], ["name", "Name it"], ["laser", "The laser"], ["driver", "Driver"], ["connect", "Connections"], ["more", "More"], ["check", "Check and save"]] as const;
type StepId = (typeof STEPS)[number][0];

/** Field names for the layer field checklist. */
const FIELD_LABEL: Record<string, string> = {
  speed: "Speed", power: "Power", powerMin: "Min power", passes: "Passes", interval: "Line interval", scanAngle: "Scan angle",
  overscan: "Overscan", bidir: "Bidirectional fill", dither: "Dithering", airAssist: "Air assist", airLevel: "Air strength",
  zOffset: "Z offset", zStep: "Z step per pass", frequency: "Frequency", qPulse: "Q-pulse", laserSource: "Laser source",
  wobble: "Wobble", crosshatch: "Crosshatch", tabs: "Tabs", overcut: "Overcut", leadIn: "Lead-in", perforate: "Perforate",
};

/** device.json with a dotted path set (undefined removes it; emptied objects go too). */
function setPath(j: Json, path: string, v: unknown): Json {
  const out = structuredClone(j);
  const ks = path.split(".");
  const chain: Json[] = [out];
  let o = out;
  for (const k of ks.slice(0, -1)) {
    if (typeof o[k] !== "object" || o[k] === null || Array.isArray(o[k])) o[k] = {};
    o = o[k];
    chain.push(o);
  }
  const last = ks[ks.length - 1];
  if (v === undefined) delete o[last];
  else o[last] = v;
  for (let i = chain.length - 1; i > 0; i--) if (!Object.keys(chain[i]).length) delete chain[i - 1][ks[i - 1]];
  return out;
}
const get = (j: Json, path: string) => path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), j);

/** A machine from a LightBurn laser, on PiLight's plain profile for its kind. */
function lbMachine(d: LbDevice): Machine {
  const kind = d.patch.kind ?? (d.patch.motion === "galvo" ? "fiber" : "diode");
  const base = catalog().find((m) => m.id === ({ diode: "diode-10w", co2: "co2-60w", fiber: "fiber-30w", mopa: "mopa-60w", uv: "uv-5w" } as Record<string, string>)[kind]) ?? catalog()[0];
  return { ...base, family: "", ...d.patch, name: d.name };
}

/** A laser the user has, as a device to start from (their own manufacturer and model, or its name). */
export function packageFromMachine(m: Machine): DevicePackage {
  const entry = LASER_CATALOG.find((c) => c.maker === m.maker)?.models.find((x) => x.model === m.model);
  const w = deviceFromMachine(catalog(), m, {
    manufacturer: m.maker ?? "", model: m.model ?? m.name, watts: entry?.powers.length ? entry.powers : [m.watts], about: entry?.note,
  }, { xtool: xtoolProfileFor(m) ?? undefined });
  return { json: { ...w.json, id: "", author: "" }, files: w.files };
}

export function LaserDeviceEditor({ start, preset, onAdd, onClose }: {
  /** a device to edit (no Start step) */
  start?: DevicePackage | null;
  /** what Find my Laser read (controller, family, connection), for a laser it didn't know */
  preset?: Partial<Machine> | null;
  /** in Add Laser: the laser the saved device sets up, on to its connection and name */
  onAdd?: (m: Machine) => void;
  onClose?: () => void;
}) {
  const machines = useStore((s) => s.machines);
  const [pkg, setPkg] = useState<DevicePackage | null>(() => start ?? (preset ? fromPreset(preset) : null));
  const [step, setStep] = useState<StepId>(start || preset ? "name" : "start");
  const [idEdited, setIdEdited] = useState(!!start?.json?.id);
  const [loaded, setLoaded] = useState<DevicePackage | null>(null);
  const [lb, setLb] = useState<LbDevice[] | null>(null);
  const [busy, setBusy] = useState(false);
  const j = pkg?.json;
  const d: DriverDescriptor | undefined = j ? driverById(j.driver?.id) : undefined;
  const set = (path: string, v: unknown) => setPkg((p) => {
    if (!p) return p;
    let json = setPath(p.json, path, v);
    // the id follows the manufacturer and model until someone types one
    if (!idEdited && (path === "manufacturer" || path === "model")) json = { ...json, id: suggestId(json.manufacturer, json.model) };
    return { ...p, json };
  });
  const begin = (p: DevicePackage, keepId = false) => {
    const json = keepId ? p.json : { ...p.json, id: suggestId(p.json.manufacturer ?? "", p.json.model ?? "") };
    setPkg({ ...p, json });
    setIdEdited(keepId);
    setStep("name");
  };
  const check = useMemo(() => (pkg ? checkDevice({ json: pkg.json, read: (p) => pkg.files[p], raw: (p) => (pkg.files[p] instanceof Uint8Array ? (pkg.files[p] as Uint8Array) : undefined) }) : null), [pkg]);
  const picture = useMemo(() => {
    const b = j?.image ? pkg?.files[j.image] : undefined;
    const type = j?.image ? PICTURE_TYPES[String(j.image).split(".").pop()!.toLowerCase()] : undefined;
    return b instanceof Uint8Array && type ? URL.createObjectURL(new Blob([b as BlobPart], { type })) : undefined;
  }, [pkg?.files, j?.image]);
  useEffect(() => () => { if (picture) URL.revokeObjectURL(picture); }, [picture]);
  const choosePicture = async () => {
    const p = await openFile({ filters: [{ name: "Picture", extensions: Object.keys(PICTURE_TYPES) }] });
    if (!p || Array.isArray(p) || !pkg) return;
    const bytes = Uint8Array.from(atob(await api.readB64(p)), (c) => c.charCodeAt(0));
    if (bytes.length > 2_000_000) return toast("That picture is over 2 MB: a smaller one, please (about 600 pixels across is plenty).", "error");
    const name = `picture.${p.split(".").pop()!.toLowerCase()}`;
    const files = { ...pkg.files };
    if (pkg.json.image) delete files[pkg.json.image];
    setPkg({ json: { ...pkg.json, image: name }, files: { ...files, [name]: bytes } });
  };
  const dropPicture = () => {
    if (!pkg?.json.image) return;
    const files = { ...pkg.files };
    delete files[pkg.json.image];
    setPkg({ json: { ...pkg.json, image: undefined }, files });
  };
  const at = STEPS.findIndex(([s]) => s === step);
  const nextStep = () => setStep(STEPS[Math.min(at + 1, STEPS.length - 1)][0]);

  // ---- starting points
  const fromLightBurn = async () => {
    const p = await openFile({ filters: [{ name: "LightBurn file (.lbdev, .lbvendor, .lbzip)", extensions: LIGHTBURN_EXTENSIONS }] });
    if (!p || Array.isArray(p)) return;
    try {
      const r = await readLightBurnFile(p, api.readText, async (f) => Uint8Array.from(atob(await api.readB64(f)), (c) => c.charCodeAt(0)));
      if (r.devices.length === 1) takeLb(r.devices[0], r.vendor?.maker);
      else setLb(r.devices.map((x) => ({ ...x, maker: r.vendor?.maker } as LbDevice & { maker?: string })));
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };
  const takeLb = (x: LbDevice, maker?: string) => {
    const w = deviceFromMachine(catalog(), lbMachine(x), { manufacturer: maker ?? "", model: x.name });
    begin({ json: { ...w.json, author: "" }, files: w.files });
    if (x.notes.length) toast(x.notes.join(" "));
  };
  const fromPidev = async () => {
    const p = await openFile({ filters: [{ name: "PiLight laser device", extensions: ["pidev"] }] });
    if (!p || Array.isArray(p)) return;
    try {
      const dev = await readPidev(Uint8Array.from(atob(await api.readB64(p)), (c) => c.charCodeAt(0)), p);
      const files: Files = {};
      collectFiles(dev.json, dev.read, files, dev.raw);
      setLoaded({ json: dev.json, files });
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  // ---- save
  const install = async (andAdd: boolean) => {
    if (!pkg || !check || check.errors.length) return;
    setBusy(true);
    try {
      const { installDevice } = await import("../lib/pidev/installed");
      const dev = await installDevice(pkg.json, pkg.files);
      const { maker, models } = deviceModels(dev);
      const model = models.find((m) => m.variant === undefined || (dev.json.variants ?? []).find((v: Json) => v.default)?.label === m.variant) ?? models[0];
      if (andAdd && onAdd) {
        const m = fromCatalog(catalog(), maker, model, model.powers[0]);
        if (m) onAdd(preset ? { ...m, ...pick(preset, ["connKind", "address", "link", "baud", "family"]) } : m);
      } else {
        toast(`Saved the ${maker} ${dev.json.model} device: it's in Add Laser's list.`);
        onClose?.();
      }
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(false);
    }
  };
  const saveFile = async () => {
    if (!pkg || !check || check.errors.length) return;
    const { saveDeviceFile } = await import("../lib/pidev/installed");
    try {
      const path = await saveDeviceFile(pkg.json, pkg.files);
      if (path) { toast(`Saved ${path.split(/[\\/]/).pop()}.`); api.revealFile(path).catch(() => {}); }
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    }
  };

  return (
    <div className="device-editor">
      <nav className="prefs-tabs">
        {STEPS.filter(([s]) => s !== "start" || !start).map(([s, label]) => (
          <button key={s} className={s === step ? "on" : ""} disabled={!pkg && s !== "start"} onClick={() => setStep(s)}>{label}</button>
        ))}
      </nav>
      <div className="device-editor-body">
        {step === "start" && (
          <div className="wiz-form">
            <p className="wiz-lead">Describe the laser once, as a laser device file. It joins Add Laser's list, and you can share it.</p>
            <div className="device-starts">
              <button className="btn" onClick={() => begin({ json: blankDevice("grbl", "diode", catalog()), files: {} })}>Start from scratch</button>
              <button className="btn" onClick={fromLightBurn} title="A LightBurn device file (.lbdev), manufacturer file (.lbvendor) or settings bundle (.lbzip)">From a LightBurn file…</button>
              <button className="btn" onClick={fromPidev}>From a laser device file (.pidev)…</button>
            </div>
            {lb && (
              <label className="field">
                <span className="field-label">The file has {lb.length} lasers: which one?</span>
                <PopSelect value="" onChange={(v) => takeLb(lb[+v], (lb[+v] as { maker?: string }).maker)} options={[{ value: "", label: "Choose…" }, ...lb.map((x, i) => ({ value: String(i), label: x.name }))]} />
              </label>
            )}
            {loaded && (
              <div className="wiz-summary">
                <div><span>Read</span>{loaded.json.manufacturer} {loaded.json.model}, version {loaded.json.version}</div>
                <div className="row">
                  <button className="btn" onClick={() => begin({ json: { ...loaded.json, version: nextVersion(loaded.json.version) }, files: loaded.files }, true)} title="Same device, next version: lasers set up from it take its new values">Edit it (version {nextVersion(loaded.json.version)})</button>
                  <button className="btn" onClick={() => begin({ json: { ...loaded.json, version: "1.0.0", model: `${loaded.json.model} (mine)`, verified: undefined }, files: loaded.files })} title="A device of its own, with a new id: the two never depend on each other">Make a new device based on it</button>
                </div>
              </div>
            )}
            {machines.some((m) => !m.virtualLaser) && (
              <label className="field">
                <span className="field-label">From one of my lasers</span>
                <PopSelect value="" onChange={(id) => { const m = machines.find((x) => x.id === id); if (m) begin(packageFromMachine(m)); }} options={[{ value: "", label: "Choose…" }, ...machines.filter((m) => !m.virtualLaser).map((m) => ({ value: m.id, label: m.name }))]} />
              </label>
            )}
          </div>
        )}

        {j && step === "name" && (
          <div className="wiz-form">
            <p className="wiz-lead">Who makes it, and what is it called? (Built it yourself? Put your own name.)</p>
            <div className="grid2">
              <Text label="Manufacturer" value={j.manufacturer} onChange={(v) => set("manufacturer", v)} />
              <Text label="Model" value={j.model} onChange={(v) => set("model", v)} />
              <Text label="Written by" value={j.author ?? ""} onChange={(v) => set("author", v || undefined)} hint="You, or the manufacturer" />
              <Text label="Support page (optional)" value={j.supportUrl ?? ""} onChange={(v) => set("supportUrl", v || undefined)} />
            </div>
            <div className="field">
              <span className="field-label">Picture (optional, shown in Add Laser)</span>
              <div className="row device-picture">
                {picture && <img src={picture} alt="" />}
                <button className="btn small" onClick={choosePicture}>{picture ? "Change…" : "Choose…"}</button>
                {picture && <button className="btn small" onClick={dropPicture}>Remove</button>}
              </div>
            </div>
            <label className="field">
              <span className="field-label">About it (shown when it's picked)</span>
              <textarea rows={2} value={j.about ?? ""} onChange={(e) => set("about", e.target.value || undefined)} />
            </label>
            <div className="grid2">
              <Text label="Device id" value={j.id} onChange={(v) => { setIdEdited(true); set("id", v); }} hint="Never reused: a manufacturer uses its web address backwards (com.example.model)" />
              <Text label="Version" value={j.version} onChange={(v) => set("version", v)} hint="Higher versions replace lower ones" />
            </div>
          </div>
        )}

        {j && step === "laser" && (
          <div className="wiz-form">
            <div className="field">
              <span className="field-label">Laser type</span>
              <Segmented<LaserKind> value={j.laser.kind} onChange={(k) => {
                let json = setPath(j, "laser.kind", k);
                // a driver that can't drive it: the first one that can
                if (!d?.kinds.includes(k)) json = { ...json, driver: { id: DRIVERS.find((x) => x.kinds.includes(k))!.id } };
                const nd = driverById(json.driver.id)!;
                if (!nd.motion.includes(json.laser.motion)) json = setPath(json, "laser.motion", nd.motion[0]);
                setPkg({ ...pkg!, json });
              }} options={KINDS} />
            </div>
            {d && d.motion.length > 1 && (
              <div className="field">
                <span className="field-label">Motion</span>
                <Segmented<string> value={j.laser.motion} onChange={(v) => set("laser.motion", v)} options={[["gantry", "Gantry (XY)"], ["galvo", "Galvo (scan head)"]]} />
              </div>
            )}
            <div className="grid2">
              <Text label="Power choices (W)" value={(j.laser.watts ?? []).join(", ")} onChange={(v) => set("laser.watts", v.split(/[,\s]+/).map(Number).filter((x) => x > 0))} hint="The first is the default, e.g. 10, 20, 40" />
              <span />
              <NumIn label={j.laser.motion === "galvo" ? "Field width (mm)" : "Work area width (mm)"} value={j.laser.workArea?.x} onChange={(v) => set("laser.workArea.x", v)} />
              <NumIn label={j.laser.motion === "galvo" ? "Field depth (mm)" : "Work area depth (mm)"} value={j.laser.workArea?.y} onChange={(v) => set("laser.workArea.y", v)} />
              <NumIn label="Max height (mm, optional)" value={j.laser.maxHeight} onChange={(v) => set("laser.maxHeight", v)} />
              <NumIn label="Beam spot (mm, optional)" value={j.laser.spot} onChange={(v) => set("laser.spot", v)} />
            </div>
            <div className="field">
              <span className="field-label">Origin (where X0 Y0 is)</span>
              <Segmented<string> value={j.laser.workArea?.origin ?? (j.laser.motion === "galvo" ? "center" : "frontLeft")} onChange={(v) => set("laser.workArea.origin", v)} options={[["rearLeft", "Rear left"], ["frontLeft", "Front left"], ["center", "Center"]]} />
            </div>
            <div className="wiz-toggles">
              {([["zAxis", "Motorized Z"], ["autoFocus", "Auto focus"], ["camera", "Camera"], ["rotary", "Rotary"], ["airAssist", "Air assist"]] as const).map(([k, label]) => (
                <Toggle key={k} label={label} value={!!j.laser.features?.[k]} onChange={(v) => set(`laser.features.${k}`, v || undefined)} />
              ))}
              <Toggle label="Fixed power (the layer pane has no Power)" value={(j.layerFields?.hide ?? []).includes("power")} onChange={(v) => set("layerFields.hide", toggleIn(j.layerFields?.hide, "power", v))} />
            </div>
          </div>
        )}

        {j && d && step === "driver" && <DriverStep j={j} d={d} files={pkg!.files} setPkg={(json, files) => setPkg({ json, files: files ?? pkg!.files })} />}

        {j && d && step === "connect" && (
          <div className="wiz-form">
            <p className="wiz-lead">How does it connect? Tick every way it can; PiLight starts on the one you pick.</p>
            <div className="wiz-toggles">
              {LINKS.filter(([l]) => d.links.includes(l as never)).map(([l, label]) => (
                <Toggle key={l} label={label} value={j.connect?.[l] !== undefined} onChange={(v) => {
                  let json = setPath(j, `connect.${l}`, v ? {} : undefined);
                  const on = LINKS.map(([x]) => x).filter((x) => json.connect?.[x] !== undefined);
                  if (!on.includes(json.connect?.start)) json = setPath(json, "connect.start", on[0]);
                  setPkg({ ...pkg!, json });
                }} />
              ))}
            </div>
            <div className="field">
              <span className="field-label">Starts on</span>
              <Segmented<string> value={j.connect?.start ?? ""} onChange={(v) => set("connect.start", v)} options={LINKS.filter(([l]) => j.connect?.[l] !== undefined) as [string, string][]} />
            </div>
            {j.connect?.usb !== undefined && (
              <Text label="USB ids (optional)" value={(j.connect.usb.ids ?? []).map((x: Json) => `${x.vid}:${x.pid}`).join(", ")} onChange={(v) => {
                const ids = v.split(/[,\s]+/).map((x) => x.match(/^(0x[0-9a-f]{4}):(0x[0-9a-f]{4})$/i)).filter(Boolean).map((m) => ({ vid: m![1].toLowerCase(), pid: m![2].toLowerCase() }));
                set("connect.usb.ids", ids.length ? ids : undefined);
              }} hint="vendor:product, e.g. 0x1a86:0x7523 (Find my Laser shows them), so PiLight can tell it's this laser" />
            )}
            {d.id === "grbl" && (
              <Text label="What its controller says when it starts (optional)" value={(j.connect?.grblBanner ?? []).join(", ")} onChange={(v) => set("connect.grblBanner", v.trim() ? v.split(/\s*,\s*/).filter(Boolean) : undefined)} hint="Words from its start-up line, e.g. OLF for Ortur, so Find my Laser can name it" />
            )}
          </div>
        )}

        {j && d && step === "more" && <MoreStep j={j} d={d} set={set} />}

        {j && step === "check" && check && (
          <div className="wiz-form">
            {check.errors.length ? (
              <div className="device-problems">
                <b>Fix these first:</b>
                <ul>{check.errors.map((e) => <li key={e}>{e}</li>)}</ul>
              </div>
            ) : (
              <p className="wiz-lead">The {j.manufacturer} {j.model} is ready{j.variants?.length ? ` (${j.variants.length} versions)` : ""}.</p>
            )}
            {check.warnings.length > 0 && <div className="muted-text">Ignored: {check.warnings.join("; ")}</div>}
            <div className="muted-text">It stays on this computer until you share it. It shows as “unverified” until it has run a job.</div>
            <div className="row">
              <span className="spacer" />
              <button className="btn" disabled={!!check.errors.length} onClick={saveFile}>Save the device file…</button>
              {onAdd
                ? <button className="btn primary" disabled={!!check.errors.length || busy} onClick={() => install(true)}>Add this laser</button>
                : <button className="btn primary" disabled={!!check.errors.length || busy} onClick={() => install(false)}>Save to Add Laser's list</button>}
            </div>
          </div>
        )}
        {pkg && step !== "check" && step !== "start" && (
          <div className="row"><span className="spacer" />{onClose && <button className="btn" onClick={onClose}>Cancel</button>}<button className="btn primary" onClick={nextStep}>Next</button></div>
        )}
      </div>
    </div>
  );
}

/** Find my Laser's reading as a starting device. */
function fromPreset(p: Partial<Machine>): DevicePackage {
  const kind = p.kind ?? "diode";
  const base = catalog().find((m) => m.id === ({ diode: "diode-10w", co2: "co2-60w", fiber: "fiber-30w", mopa: "mopa-60w", uv: "uv-5w" } as Record<string, string>)[kind]) ?? catalog()[0];
  const w = deviceFromMachine(catalog(), { ...base, ...p, kind } as Machine, { manufacturer: p.maker ?? "", model: p.model ?? "" });
  return { json: { ...w.json, id: "", author: "" }, files: w.files };
}

const pick = <T extends object>(o: T, keys: (keyof T)[]): Partial<T> => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]])) as Partial<T>;
const toggleIn = (list: string[] | undefined, k: string, on: boolean) => {
  const out = (list ?? []).filter((x) => x !== k);
  if (on) out.push(k);
  return out.length ? out : undefined;
};

/** Every package file a device refers to (lens files, camera data, materials), read for a copy of it. */
function collectFiles(j: Json, read: (p: string) => unknown, out: Files, raw?: (p: string) => Uint8Array | undefined) {
  const add = (p: unknown) => { if (typeof p === "string" && read(p) !== undefined) out[p] = read(p); };
  if (typeof j.image === "string" && raw?.(j.image)) out[j.image] = raw(j.image);
  for (const v of [j, ...(j.variants ?? []).map((x: Json) => ({ ...x.set }))]) {
    add(get(v, "corrections.lens.cor") ?? v["corrections.lens"]?.cor);
    add(get(v, "corrections.lens.calibration") ?? v["corrections.lens"]?.calibration);
    add(get(v, "driver.settings.camera") ?? v["driver.settings"]?.camera);
  }
  for (const set of Object.values((j.materials?.sets ?? {}) as Record<string, Json>)) for (const f of Object.values(set.byWatts ?? {})) add(f);
}

function Text({ label, value, onChange, hint }: { label: string; value: string; onChange: (v: string) => void; hint?: string }) {
  return (
    <label className="field" title={hint}>
      <span className="field-label">{label}</span>
      <input value={value ?? ""} onChange={(e) => onChange(e.target.value)} placeholder={hint} />
    </label>
  );
}

/** A number that may be left empty (the driver's value then). */
function NumIn({ label, value, onChange, placeholder, hint }: { label: string; value: number | undefined; onChange: (v: number | undefined) => void; placeholder?: string; hint?: string }) {
  const [text, setText] = useState(value === undefined ? "" : String(value));
  // a value set from elsewhere (the manufacturer's files) shows
  useEffect(() => { if (Number(text) !== value && !(text.trim() === "" && value === undefined)) setText(value === undefined ? "" : String(value)); }, [value]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <label className="field" title={hint}>
      <span className="field-label">{label}</span>
      <input inputMode="decimal" value={text} placeholder={placeholder} onChange={(e) => {
        setText(e.target.value);
        const n = Number(e.target.value);
        onChange(e.target.value.trim() === "" ? undefined : Number.isFinite(n) ? n : value);
      }} />
    </label>
  );
}

/** The driver, its profile (xTool) and its settings form, made from its descriptor; galvos read the manufacturer's files. */
/** The xTool driver's options and their choices, in words. */
const OPTION_LABEL: Record<string, string> = { rasterRules: "Fill and picture rules", jobFormat: "Job format", jobStart: "Starting a job", camera: "Camera", focus: "Measuring the material" };
const OPTION_VALUE: Record<string, string> = {
  x1: "X1", pSeries: "P-series", xf: ".xf file", gcode: "Packed G-code", liftTable: "Sets the table", upload: "Plain upload (lid shut)",
  auto: "The laser's cameras", lidOpen: "Camera in the lid", overview: "Fixed overview camera", measure: "The laser's own", bedLift: "IR sensor, bed raised",
};

function DriverStep({ j, d, files, setPkg }: { j: Json; d: DriverDescriptor; files: Files; setPkg: (json: Json, files?: Files) => void }) {
  const s = j.driver.settings ?? {};
  const base = startingProfile(d, j.laser.kind, s.profile, catalog());
  const fits = DRIVERS.filter((x) => x.kinds.includes(j.laser.kind));
  const setS = (k: string, v: unknown) => setPkg(setPath(j, `driver.settings.${k}`, v));
  const galvo = d.controller === "bjjcz" || d.controller === "bsl";
  const readMaker = async () => {
    const g = { ...(base?.galvo ?? {}) } as GalvoSettings;
    const r = await chooseManufacturerSettings(g);
    if (!r) return;
    const nf: Files = { ...files };
    const out = galvoToDevice(d, r.galvo, base?.galvo, nf, "lens");
    let json = setPath(j, "driver.settings", { ...s, ...out.settings });
    json = setPath(json, "corrections.lens", out.lens);
    json = setPath(json, "layerFields.ranges", { ...(j.layerFields?.ranges ?? {}), ...(out.ranges ?? {}) });
    if (r.workArea) json = setPath(setPath(json, "laser.workArea.x", r.workArea[0]), "laser.workArea.y", r.workArea[1]);
    setPkg(json, nf);
  };
  const value = (k: string) => (s[k] !== undefined ? s[k] : galvo ? (base?.galvo as Json)?.[k] ?? (base as Json)?.[k] : (base as Json)?.[k]);
  return (
    <div className="wiz-form">
      <label className="field">
        <span className="field-label">Driver (the controller inside)</span>
        <PopSelect value={d.id} onChange={(id) => {
          const nd = driverById(id)!;
          const profile = nd.profiles ? Object.keys(nd.profiles)[0] : undefined;
          let json = setPath(j, "driver", { id, ...(profile ? { settings: { profile } } : {}) });
          if (!nd.motion.includes(json.laser.motion)) json = setPath(json, "laser.motion", nd.motion[0]);
          // links the new driver can't use go
          for (const l of ["usb", "wifi", "ethernet", "file"]) if (json.connect?.[l] !== undefined && !nd.links.includes(l as never)) json = setPath(json, `connect.${l}`, undefined);
          if (!json.connect?.[json.connect?.start]) json = setPath(json, "connect", { start: nd.links[0], [nd.links[0]]: {} });
          setPkg(json);
        }} options={fits.map((x) => ({ value: x.id, label: x.name }))} />
      </label>
      {d.profiles && (
        <label className="field">
          <span className="field-label">Model family</span>
          <PopSelect value={s.profile ?? ""} onChange={(v) => setS("profile", v)} options={Object.keys(d.profiles).map((p) => ({ value: p, label: p.toUpperCase().replace(/-/g, " ") }))} />
        </label>
      )}
      {d.options && (
        <div className="grid2">
          {Object.entries(d.options).map(([k, o]) => {
            const given = driverOptions(d, s.profile)![k];
            const set = (v: string) => {
              const own = { ...(s.options ?? {}) };
              if (v === given) delete own[k];
              else own[k] = v;
              setS("options", Object.keys(own).length ? own : undefined);
            };
            return (
              <label key={k} className="field" title={o.hint}>
                <span className="field-label">{OPTION_LABEL[k] ?? labelFor(k)}</span>
                <PopSelect value={s.options?.[k] ?? given} onChange={set} options={o.values.map((v) => ({ value: v, label: (OPTION_VALUE[v] ?? v) + (v === given ? " (the family's)" : "") }))} />
              </label>
            );
          })}
        </div>
      )}
      {galvo && (
        <div className="field">
          <span className="field-label">Manufacturer's files</span>
          <div className="row">
            <span className="muted-text" style={{ flex: 1 }}>{j.corrections?.lens?.cor ? "Lens corrections read." : "The markcfg file (and its .cor) from the laser's USB stick or the manufacturer's download set the scan head up."}</span>
            <button className="btn small" onClick={readMaker}>Choose…</button>
          </div>
        </div>
      )}
      <div className="muted-text">Leave a setting empty for the driver's value (shown in gray).</div>
      <div className="grid2">
        {Object.entries(d.settings).filter(([k, spec]) => spec.type !== "object" && k !== "camera").map(([k, spec]) =>
          spec.type === "boolean" ? (
            <Toggle key={k} label={spec.hint ?? labelFor(k)} value={!!value(k)} onChange={(v) => setS(k, v)} />
          ) : spec.type === "number" ? (
            <NumIn key={k} label={labelFor(k)} hint={spec.hint} value={s[k]} placeholder={value(k) !== undefined ? String(value(k)) : ""} onChange={(v) => setS(k, v)} />
          ) : (
            <Text key={k} label={labelFor(k)} hint={spec.hint} value={s[k] ?? ""} onChange={(v) => setS(k, v || undefined)} />
          ),
        )}
      </div>
    </div>
  );
}

const SETTING_LABEL: Record<string, string> = {
  sMax: "Max power value (S)", maxRate: "Max speed (mm/min)", accel: "Acceleration (mm/s²)", baud: "USB speed (baud)",
  offsetX: "Offset X (mm)", offsetY: "Offset Y (mm)", angle: "Rotation (°)", frameSpeed: "Frame speed (mm/s)", jumpSpeed: "Jump speed (mm/s)",
  minJumpDelay: "Min jump delay (µs)", maxJumpDelay: "Max jump delay (µs)", jumpDistanceLimit: "Jump distance limit (mm)",
  laserOnDelay: "Laser on delay (µs)", laserOffDelay: "Laser off delay (µs)", endDelay: "End delay (µs)", polygonDelay: "Polygon delay (µs)",
  ticklePulseUs: "Tickle pulse (µs)", tickleKhz: "Tickle frequency (kHz)", fpkStartPower: "FPK start power (%)", fpkIncrement: "FPK increment",
  fiberType: "Fiber type", qPulse: "Q-pulse control", pwm: "PWM power control", tickle: "Tickle",
};
const labelFor = (k: string) => {
  if (SETTING_LABEL[k]) return SETTING_LABEL[k];
  const w = k.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();
  return w.charAt(0).toUpperCase() + w.slice(1);
};

/** Optional: which layer fields show and their ranges, and the manufacturer's macros. */
function MoreStep({ j, d, set }: { j: Json; d: DriverDescriptor; set: (path: string, v: unknown) => void }) {
  const lf = j.layerFields ?? {};
  const listed = driverFields(d, j.laser.kind, j.laser.motion);
  const standard = STANDARD_FIELDS.filter((k) => !LASER_FIELDS.includes(k) || listed.has(k) || (j.laser.features?.zAxis && (k === "zOffset" || k === "zStep")));
  const optional = d.layerFields.optional.filter((k) => !standard.includes(k));
  const shown = (k: string) => (standard.includes(k) ? !(lf.hide ?? []).includes(k) : (lf.show ?? []).includes(k));
  const ranged = [...new Set(["speed", ...Object.keys(d.layerFields.limits)])].filter((k) => shown(k) || k === "speed");
  const macros: Json[] = j.macros ?? [];
  return (
    <div className="wiz-form">
      <p className="wiz-lead">Nothing here is needed: the driver's values work. Change them to fit this laser.</p>
      <div className="field">
        <span className="field-label">Layer settings it shows</span>
        <div className="device-fields">
          {[...standard, ...optional].map((k) => (
            <label key={k} className="toggle">
              <input type="checkbox" checked={shown(k)} onChange={(e) => (standard.includes(k) ? set("layerFields.hide", toggleIn(lf.hide, k, !e.target.checked)) : set("layerFields.show", toggleIn(lf.show, k, e.target.checked)))} />
              <span>{FIELD_LABEL[k] ?? k}</span>
            </label>
          ))}
        </div>
      </div>
      <div className="field">
        <span className="field-label">Ranges (empty: the driver's)</span>
        {ranged.map((k) => {
          const lim = d.layerFields.limits[k] ?? {};
          return (
            <div key={k} className="grid2 device-range">
              <NumIn label={`${FIELD_LABEL[k] ?? k} from`} value={lf.ranges?.[k]?.min} placeholder={lim.min !== undefined ? String(lim.min) : ""} onChange={(v) => set(`layerFields.ranges.${k}.min`, v)} />
              <NumIn label="to" value={lf.ranges?.[k]?.max} placeholder={lim.max !== undefined ? String(lim.max) : ""} onChange={(v) => set(`layerFields.ranges.${k}.max`, v)} />
            </div>
          );
        })}
      </div>
      <div className="field">
        <span className="field-label">Macros (Console buttons it comes with)</span>
        {macros.map((m, i) => (
          <div key={m.id ?? i} className="device-macro">
            <input value={m.name ?? ""} placeholder="Name" onChange={(e) => set("macros", macros.map((x, n) => (n === i ? { ...x, name: e.target.value } : x)))} />
            <textarea rows={2} value={m.gcode ?? ""} placeholder="G-code" onChange={(e) => set("macros", macros.map((x, n) => (n === i ? { ...x, gcode: e.target.value } : x)))} />
            <button className="btn small" onClick={() => set("macros", macros.length > 1 ? macros.filter((_, n) => n !== i) : undefined)}>Remove</button>
          </div>
        ))}
        <button className="btn small" onClick={() => set("macros", [...macros, { id: `m${Date.now().toString(36)}`, name: "", gcode: "" }])}>Add a macro</button>
      </div>
      <Toggle label="It has run jobs with PiLight (verified)" value={!!j.verified} onChange={(v) => set("verified", v || undefined)} />
    </div>
  );
}

/** File ▸ New Laser Device… / Laser Settings ▸ Edit Device…: the editor in a window of its own. */
export function LaserDeviceEditorWindow() {
  const open = useStore((s) => s.deviceEditor);
  if (!open) return null;
  const close = () => setState({ deviceEditor: null });
  return (
    <div className="modal-back">
      <div className="modal wizard">
        <header>
          <h2>{open.start ? `Edit ${open.start.json.manufacturer} ${open.start.json.model}` : "New laser device"}</h2>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="wiz-body">
          <LaserDeviceEditor start={open.start} onClose={close} />
        </div>
      </div>
    </div>
  );
}

/** Laser Settings ▸ Edit Device…: the laser's own device (the next version if the user made it, else a new device
 *  based on it), or one made from the laser's settings if it has none. */
export async function editDeviceOf(m: Machine): Promise<void> {
  const { devicePackage } = await import("../lib/pidev/installed");
  const dev = m.device ? await devicePackage(m.device.id) : undefined;
  if (!dev) {
    setState({ deviceEditor: { start: packageFromMachine(m) } });
    return;
  }
  const files: Files = {};
  collectFiles(dev.json, dev.read, files, dev.raw);
  const own = dev.source !== "shipped";
  const json = own
    ? { ...dev.json, version: nextVersion(dev.json.version) }
    : { ...dev.json, id: suggestId(dev.json.manufacturer, `${dev.json.model} mine`), version: "1.0.0", model: `${dev.json.model} (mine)`, verified: undefined };
  setState({ deviceEditor: { start: { json, files } } });
  if (!own) toast("PiLight's own device can't be changed here: this is a new device based on it.");
}

export const openNewDevice = () => setState({ deviceEditor: { start: null } });

/** Laser Settings ▸ Save to the Device (docs/PIDEV.md §11.4): a laser from the user's own device puts its settings
 *  into that device, as its next version, so they are the device's values rather than the user's changes. The
 *  device's other parts (materials, pages, connections, layer fields) stay as they are. Returns the laser, now on the
 *  new version, or undefined if it couldn't. */
export async function saveToDevice(m: Machine): Promise<Machine | undefined> {
  const inst = await import("../lib/pidev/installed");
  if (!m.device || m.device.variant || !(await inst.isUsersDevice(m.device.id))) return undefined;
  const dev = await inst.devicePackage(m.device.id);
  if (!dev || dev.json.variants?.length) return undefined;
  const o = dev.json;
  const files: Files = {};
  collectFiles(o, dev.read, files, dev.raw);
  const camera = typeof o.driver?.settings?.camera === "string" ? dev.read(o.driver.settings.camera) : undefined;
  const w = deviceFromMachine(catalog(), m, { manufacturer: o.manufacturer, model: o.model, id: o.id, version: nextVersion(o.version), author: o.author, watts: o.laser?.watts }, { xtool: camera, profile: o.driver?.settings?.profile });
  // lens files and calibrations are written afresh from the laser
  for (const k of Object.keys(files)) if (k.startsWith("lens/")) delete files[k];
  const json = {
    ...o,
    version: w.json.version,
    laser: { ...w.json.laser, ...(o.laser?.watts ? { watts: o.laser.watts } : {}) },
    driver: { ...o.driver, settings: w.json.driver.settings },
    layerFields: { ...(o.layerFields ?? {}), ...(w.json.layerFields ?? {}) },
    corrections: w.json.corrections,
    macros: w.json.macros,
  };
  for (const k of ["layerFields", "corrections", "macros"] as const) if (json[k] === undefined || (typeof json[k] === "object" && !Array.isArray(json[k]) && !Object.keys(json[k]).length)) delete json[k];
  await inst.installDevice(json, { ...files, ...w.files }, { updateLasers: false });
  const { rebaseOnDevice } = await import("../lib/pidev/deviceUpdates");
  const next = rebaseOnDevice(catalog(), m);
  // this laser is saved on the new version; other lasers from the device take its new values where they hadn't
  // changed them
  rememberMachine(next);
  setState((s) => ({ machines: s.machines.map((x) => (x.id === next.id ? next : x)), machine: s.machine?.id === next.id ? next : s.machine }));
  inst.updateLasersFromDevices();
  return next;
}

/** File ▸ Laser Devices…: the devices the user installed or made, to edit, save as a file or remove. */
export function LaserDevicesWindow() {
  const open = useStore((s) => s.deviceList);
  const machines = useStore((s) => s.machines);
  const [list, setList] = useState<Installed[] | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!open) return;
    let live = true;
    import("../lib/pidev/installed").then((m) => m.installedDevices()).then((l) => live && setList(l));
    return () => { live = false; };
  }, [open, tick, machines]);
  if (!open) return null;
  const close = () => setState({ deviceList: false });
  const lib = () => import("../lib/pidev/installed");
  const remove = async (d: Installed) => {
    const { ask } = await import("@tauri-apps/plugin-dialog");
    const keeps = d.lasers.length ? `\n\n${d.lasers.join(", ")} keep${d.lasers.length === 1 ? "s" : ""} its settings.` : "";
    const back = d.shipped ? "\n\nPiLight's own version of it comes back in Add Laser's list." : "";
    if (!(await ask(`Remove the ${d.manufacturer} ${d.model} (version ${d.version}) from Add Laser's list?${back}${keeps}\n\nSave it as a file first if you may want it again.`, { title: "Remove laser device", kind: "warning", okLabel: "Remove", cancelLabel: "Cancel" }))) return;
    await (await lib()).removeInstalledDevice(d.file);
    toast(`Removed the ${d.manufacturer} ${d.model}.`);
    setTick((t) => t + 1);
  };
  const save = async (d: Installed) => {
    const path = await (await lib()).exportInstalledDevice(d.file);
    if (path) toast(`Saved ${path.split(/[\\/]/).pop()}.`);
  };
  const edit = async (d: Installed) => {
    const dev = await (await lib()).devicePackage(d.id);
    if (!dev) return;
    const files: Files = {};
    collectFiles(dev.json, dev.read, files, dev.raw);
    setState({ deviceList: false, deviceEditor: { start: { json: { ...dev.json, version: nextVersion(dev.json.version) }, files } } });
  };
  return (
    <div className="modal-back">
      <div className="modal device-list">
        <header>
          <h2>Laser devices</h2>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="device-list-body">
          <div className="muted-text">Devices you imported or made. PiLight's own are always in Add Laser's list.</div>
          {list === null ? <div className="muted-text">Loading…</div> : !list.length ? <div className="muted-text">None yet. File ▸ Import Laser Device…, or drop a .pidev file on the window, adds one; File ▸ New Laser Device… makes one.</div> : (
            <table className="device-list-table">
              <tbody>
                {list.map((d) => (
                  <tr key={d.file}>
                    <td><b>{d.manufacturer} {d.model}</b><div className="muted-text">{d.id} · version {d.version}{d.shipped ? " · replaces PiLight's own" : ""}{d.lasers.length ? ` · used by ${d.lasers.join(", ")}` : ""}</div></td>
                    <td className="device-list-actions">
                      <button className="btn small" onClick={() => edit(d)}>Edit…</button>
                      <button className="btn small" onClick={() => save(d)}>Save as File…</button>
                      <button className="btn small danger" onClick={() => remove(d)}>Remove…</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        <footer>
          <button className="btn" onClick={() => import("../lib/pidev/installed").then((m) => m.importLaserDevice()).then(() => setTick((t) => t + 1))}>Import…</button>
          <button className="btn" onClick={() => setState({ deviceList: false, deviceEditor: { start: null } })}>New…</button>
          <span style={{ flex: 1 }} />
          <button className="btn primary" onClick={close}>Done</button>
        </footer>
      </div>
    </div>
  );
}
