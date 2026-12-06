// Known lasers for the Add Laser wizard's "By manufacturer and model" path.
// Each model starts from one of the machine profiles PiLight ships (by id) and
// may change a few things (power, work area). Add models here.
import type { Machine } from "./types";
import type { Vendor } from "./lbvendor";
import { X1_PROFILE, type XtoolProfile } from "./xcamAlign";
import { CONTRIBUTED } from "./contributed";
import { sharedModel } from "./sharedLasers";
import { GRBL_LASERS, K40_GRBL } from "./grblLasers";
import { GALVO_LASERS } from "./galvoLasers";
import omni150 from "./lensFiles/commarker-omni1-150.json";
import omni70 from "./lensFiles/commarker-omni1-70.json";
import { checkDevice, deviceModels, newer, type Device, type DeviceRef } from "./pidev/load";
import { shippedDevices } from "./pidev/shipped";

export interface CatalogModel {
  model: string;
  /** machine profile it's based on (crates/core/src/machine.rs presets) */
  base: string;
  /** laser power choices, watts (the first is the default) */
  powers: number[];
  /** anything that differs from the base profile */
  patch?: Partial<Machine>;
  /** a short note shown when it's picked */
  note?: string;
  /** run on a real laser of this model with PiLight (jobs burned). Others show as "unverified" until someone says it works. */
  verified?: boolean;
  /** material settings that come with it (a shared laser's), added to the library when it's added */
  materials?: import("./sharedLasers").SharedMaterial[];
  /** the manufacturer's own material settings, by the laser power chosen (W); takes the place of `materials` for that power.
   *  Settings hold only what differs from the library's defaults. */
  makerMaterials?: { source: string; byPower: Record<number, import("./sharedLasers").SharedMaterial[]> };
  /** versions of one laser (e.g. its lenses) share a group: adding one offers to add the others too */
  group?: string;
  /** what tells this version apart within its group ("150 mm lens") */
  variant?: string;
  /** xTool V2 models measured on a real machine: camera targets, red dot, Measure */
  xtool?: XtoolProfile;
  /** the manufacturer's own Laser Settings pages (deviceTabs.ts) */
  pages?: import("./deviceTabs").MakerPage[];
  /** came from a laser device file (.pidev, docs/PIDEV.md): PiLight's own, or one the user installed */
  device?: DeviceRef;
  /** came from a manufacturer file (.lbvendor) the user imported */
  imported?: { file: string; found: string[]; image?: string; supportUrl?: string };
}

export interface CatalogMaker {
  maker: string;
  /** the app this manufacturer's lasers are normally used with, named in the laser test's recording step (LightBurn if not set) */
  app?: string;
  models: CatalogModel[];
}

const v2 = "Uses xTool's encrypted protocol: design and test on the virtual laser for now.";
const p3kin = "Connects over Wi-Fi or USB. Jobs, framing and its camera are still being added.";

const coxNote = "RF CO2 galvo on a BSL card. PiLight's BSL driver isn't written yet: design and preview here; burning comes once its USB connection has been recorded.";

const omniNote = "UV galvo on a JCZ (EZCAD) card. Comes set up with ComMarker's lens corrections. Run Field calibration in Laser Settings ▸ Advanced to make it exact for your laser.";
const omni150Note = "UV galvo on a JCZ (EZCAD) card. Comes set up with ComMarker's lens corrections and a calibration measured on an Omni 1, so it's within about a millimeter from the start. Run Field calibration in Laser Settings ▸ Advanced to make it exact for your laser.";
/** what ships with each lens: the manufacturer's lens corrections (+ a calibration measured over them) */
const lens = (f: { fieldSize: number; cor: unknown; correction?: unknown }) =>
  ({ fieldSize: f.fieldSize, cor: f.cor, ...(f.correction ? { correction: f.correction } : {}) }) as unknown as Machine["galvo"];

const CATALOG: CatalogMaker[] = [
  {
    maker: "ComMarker",
    app: "ComMarker Studio",
    models: [
      // set up as its manual sets LightBurn (2026-12-02): lens A 140 × 140 mm, lens B 200 × 200 mm
      { verified: true, model: "COX (140 mm lens A)", base: "commarker-cox", powers: [40], patch: { autoFocus: true }, note: coxNote, group: "COX", variant: "140 mm lens A" },
      { model: "COX (200 mm lens B)", base: "commarker-cox", powers: [40], patch: { bedW: 200, bedH: 200, autoFocus: true }, note: coxNote, group: "COX", variant: "200 mm lens B" },
      // 5 W UV galvo on a JCZ (EZCAD) card (the user's, 2026-12-04): 150 mm lens, 70 mm optional
      { verified: true, model: "Omni 1 (150 mm lens)", base: "commarker-omni1", powers: [5], patch: { galvo: lens(omni150) }, note: omni150Note, group: "Omni 1", variant: "150 mm lens" },
      { model: "Omni 1 (70 mm lens)", base: "commarker-omni1", powers: [5], patch: { bedW: 70, bedH: 70, galvo: lens(omni70) }, note: omniNote, group: "Omni 1", variant: "70 mm lens" },
    ],
  },
  {
    maker: "xTool",
    app: "xTool Studio",
    models: [
      { model: "D1 Pro / D1 Pro 2.0", base: "xtool-d1pro", powers: [10, 20, 40] },
      { model: "S1", base: "xtool-s1", powers: [10, 20, 40], note: "USB support is experimental: try a low-power test first." },
      { model: "F1 / F1 Ultra", base: "xtool-f1", powers: [10, 20], note: v2 },
      { model: "F2", base: "xtool-f2", powers: [15], note: `Set up here with its 15 W blue diode (it also has a 5 W infrared laser). ${v2}` },
      { verified: true, model: "F2 Ultra", base: "xtool-f2ultra", powers: [60], note: `Set up here with its 60 W MOPA laser (it also has a 40 W diode). ${v2}` },
      { verified: true, model: "F2 Ultra UV", base: "xtool-f2ultra-uv", powers: [5], note: v2 },
      // P2, P2S and P3 work the same way (the user, 2026-12-02): the F2 Ultra's request set over the V2 connection,
      // their own camera; whatever is learnt from the P3 applies to all three
      { model: "P2 / P2S", base: "xtool-p2", powers: [55], patch: { camera: true }, note: "Connects over Wi-Fi or USB. Jobs and its overview camera are new and not yet tried on a real P2 or P2S." },
      { verified: true, model: "P3", base: "xtool-p2", powers: [80], patch: { bedW: 915, bedH: 458, camera: true, autoFocus: true }, note: p3kin },
      { model: "M1 / M1 Ultra", base: "xtool-m1", powers: [5, 10, 20], note: v2 },
      { model: "M2", base: "xtool-m2", powers: [10, 20], note: `Set up here with its blue diode (it also takes a 3 W infrared module). ${v2}` },
      { verified: true, model: "X1", base: "xtool-x1", powers: [55], note: "Set up here with its CO2 module. Connects over Wi-Fi; its camera lines itself up from the bed targets.", xtool: X1_PROFILE },
    ],
  },
  {
    maker: "Ortur",
    models: [
      {
        model: "Aufero 2 S2",
        verified: true,
        base: "diode-10w",
        powers: [10, 20],
        patch: { bedW: 390, bedH: 390, maxRate: 10200, accel: 1800, zAxis: true, maxHeight: 50 },
        note: "GRBL diode. These use current-position jobs — position the head by hand and run from there.",
      },
    ],
  },
];

// GRBL lasers (grblLasers.ts) and JCZ / BSL galvos (galvoLasers.ts), under their maker; a model already listed keeps its own entry
for (const g of [...GRBL_LASERS, K40_GRBL, ...GALVO_LASERS]) {
  const same = CATALOG.find((c) => c.maker.toLowerCase() === g.maker.toLowerCase());
  if (!same) { CATALOG.push({ maker: g.maker, models: [...g.models] }); continue; }
  for (const m of g.models) if (!same.models.some((x) => x.model.toLowerCase() === m.model.toLowerCase())) same.models.push(m);
}

// lasers shared by PiLight users (src/lib/contributed/*.json), under their maker
for (const s of CONTRIBUTED) {
  const model = sharedModel(s);
  const same = CATALOG.find((c) => c.maker.toLowerCase() === s.maker.toLowerCase());
  if (same) {
    if (!same.models.some((x) => x.model.toLowerCase() === model.model.toLowerCase())) same.models.push(model);
  } else CATALOG.push({ maker: s.maker, models: [model] });
}
CATALOG.sort((a, b) => a.maker.localeCompare(b.maker, undefined, { sensitivity: "base" }));

const byModel = (a: CatalogModel, b: CatalogModel) => a.model.localeCompare(b.model, undefined, { numeric: true, sensitivity: "base" });

/** The catalog with each manufacturer's models in name order ("F2" before "F2 Ultra", "M1" before "M2"). Laser
 *  device files (shipped, then the user's) join it with `addDevice`. */
export const LASER_CATALOG: CatalogMaker[] = CATALOG.map((c) => ({ ...c, models: [...c.models].sort(byModel) }));

/** Put a device's models in the catalog. They take the place of a built-in entry of the same manufacturer and
 *  model, and of an older version of the same device; a newer version already there is kept. Returns false (and
 *  changes nothing) if the device has errors. */
export function addDevice(dev: Device): boolean {
  const check = checkDevice(dev);
  if (check.errors.length) {
    console.warn(`Laser device ${dev.json?.id ?? dev.source} not loaded:`, check.errors);
    return false;
  }
  const { maker, models } = deviceModels(dev);
  const same = (m: CatalogModel) => m.device?.id === dev.json.id;
  const have = LASER_CATALOG.flatMap((c) => c.models).find(same);
  if (have?.device && newer(have.device.version, dev.json.version) > 0) return true;
  for (const c of LASER_CATALOG) c.models = c.models.filter((m) => !same(m));
  let mk = LASER_CATALOG.find((c) => c.maker.toLowerCase() === maker.toLowerCase());
  if (!mk) {
    mk = { maker, models: [] };
    LASER_CATALOG.push(mk);
    LASER_CATALOG.sort((a, b) => a.maker.localeCompare(b.maker, undefined, { sensitivity: "base" }));
  }
  const names = new Set(models.map((m) => m.model.toLowerCase()));
  mk.models = [...mk.models.filter((m) => !names.has(m.model.toLowerCase())), ...models].sort(byModel);
  return true;
}

for (const d of shippedDevices()) addDevice(d);

/** The built-in list plus the makers imported from .lbvendor files. */
export function catalogWith(vendors: Vendor[]): CatalogMaker[] {
  const list: CatalogMaker[] = LASER_CATALOG.map((c) => ({ ...c, models: [...c.models] }));
  for (const v of vendors) {
    const models: CatalogModel[] = v.models.map((m) => ({
      model: m.model,
      base: m.patch.motion === "galvo" ? "fiber-30w" : "diode-10w",
      powers: m.patch.watts ? [m.patch.watts] : [],
      patch: { family: "", ...m.patch },
      note: m.notes.join(" ") || undefined,
      imported: { file: v.file, found: m.found, image: v.image, supportUrl: v.supportUrl },
    }));
    const same = list.find((c) => c.maker.toLowerCase() === v.maker.toLowerCase());
    if (same) same.models.push(...models);
    else list.push({ maker: v.maker, models });
  }
  // manufacturers A→Z
  list.sort((a, b) => a.maker.localeCompare(b.maker, undefined, { sensitivity: "base" }));
  return list;
}

/** The other versions of a catalog laser (same maker and group, e.g. its other lenses). */
export function variantsOf(catalog: CatalogMaker[], maker?: string, model?: string): CatalogModel[] {
  const mk = catalog.find((c) => c.maker.toLowerCase() === (maker ?? "").toLowerCase());
  const me = mk?.models.find((x) => x.model === model);
  if (!mk || !me?.group) return [];
  return mk.models.filter((x) => x !== me && x.group === me.group);
}

/** The laser a catalog pick describes (a new entry, not yet saved). */
export function fromCatalog(profiles: Machine[], maker: string, model: CatalogModel, watts?: number): Machine | null {
  const base = profiles.find((m) => m.id === model.base);
  if (!base) return null;
  const w = watts ?? model.patch?.watts ?? base.watts;
  const power = model.powers.length ? ` ${w} W` : "";
  // a model may change a few galvo settings (the lens field…) without wiping the rest
  const galvo = model.patch?.galvo && base.galvo ? { ...base.galvo, ...model.patch.galvo } : (model.patch?.galvo ?? base.galvo);
  const device = model.device ? { id: model.device.id, version: model.device.version, ...(model.device.variant ? { variant: model.device.variant } : {}) } : undefined;
  return { ...base, ...model.patch, ...(galvo ? { galvo } : {}), watts: w, maker, model: model.model, name: `${maker} ${model.model.split(" / ")[0]}${power}`, ...(device ? { device } : {}) };
}

/** The measured xTool profile for a laser added from the catalog (by maker and model), if any. */
export function xtoolProfileFor(m: { maker?: string; model?: string } | null | undefined): XtoolProfile | null {
  if (!m?.maker || !m.model) return null;
  return LASER_CATALOG.find((c) => c.maker === m.maker)?.models.find((x) => x.model === m.model)?.xtool ?? null;
}

/** The app a laser is normally used with (for the laser test's "Show PiLight how … does it" step). */
export function makerAppFor(m: { maker?: string; controller?: string } | null | undefined): string {
  if (m?.controller === "xtool") return "xTool Studio";
  const c = m?.maker ? LASER_CATALOG.find((x) => x.maker.toLowerCase() === m.maker!.toLowerCase()) : undefined;
  return c?.app ?? "LightBurn";
}

/** The makers and models that use a GRBL controller (for Find my Laser: a GRBL board doesn't say which laser it's in). */
export function grblCatalog(profiles: Pick<Machine, "id" | "controller">[], list: CatalogMaker[] = LASER_CATALOG): CatalogMaker[] {
  return catalogOn(profiles, "grbl", list);
}

/** The makers and models on one controller (a GRBL board, a BSL or JCZ galvo card…). */
export function catalogOn(profiles: Pick<Machine, "id" | "controller">[], controller: string, list: CatalogMaker[] = LASER_CATALOG): CatalogMaker[] {
  const ctl = (x: CatalogModel) => x.patch?.controller ?? profiles.find((p) => p.id === x.base)?.controller;
  return list.map((c) => ({ ...c, models: c.models.filter((x) => ctl(x) === controller) })).filter((c) => c.models.length > 0);
}

// words some GRBL lasers report (their USB name, $I build info) that name the maker without saying it
const MAKER_HINTS: [RegExp, string][] = [
  [/\bOLF\b|ortur/i, "Ortur"],
  [/falcon|creality/i, "Creality"],
  [/\bray ?5\b|longer/i, "Longer"],
  [/jinsoku|sainsmart/i, "SainSmart"],
];

/** The maker a found GRBL laser most likely is, from what it reported, if one of the listed makers fits. */
export function guessMaker(makers: CatalogMaker[], said: string): string | undefined {
  const flat = said.toLowerCase().replace(/[^a-z0-9]/g, "");
  const named = makers.find((c) => {
    const n = c.maker.toLowerCase().replace(/[^a-z0-9]/g, "");
    return n.length >= 3 && flat.includes(n);
  });
  if (named) return named.maker;
  for (const [re, maker] of MAKER_HINTS) if (re.test(said) && makers.some((c) => c.maker === maker)) return maker;
  return undefined;
}

/** A catalog laser nobody has confirmed works with PiLight yet (lasers set up by hand or from a file aren't in the catalog: null). */
export function unverifiedModel(m: { maker?: string; model?: string } | null | undefined, list: CatalogMaker[] = LASER_CATALOG): boolean {
  if (!m?.maker || !m.model) return false;
  const x = list.find((c) => c.maker.toLowerCase() === m.maker!.toLowerCase())?.models.find((y) => y.model === m.model);
  return !!x && !x.imported && !x.verified;
}

/** The wording shown beside an unverified laser and under the list. */
export const UNVERIFIED = "unverified";
export const UNVERIFIED_NOTE = "Unverified: nobody has told PiLight yet that this exact laser works with it. It uses PiLight's standard driver for its kind and should work; once you've run a job, Laser Settings lets you say how it went.";
