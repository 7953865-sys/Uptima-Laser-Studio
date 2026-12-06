// What each PiLight driver offers a laser device file (.pidev, docs/PIDEV.md §6): the lasers it can drive, the
// links it speaks, its layer fields and their limits, its settings, and the built-in profile it starts from.
// A device names one driver and only says what differs; it never refers to another device.
import type { Controller, LaserKind } from "../types";

export type DeviceLink = "usb" | "wifi" | "ethernet" | "file";
export type Motion = "gantry" | "galvo";

/** One driver setting a device may give: its type and, for numbers, its limits. */
export interface SettingSpec {
  type: "number" | "boolean" | "string" | "object";
  min?: number;
  max?: number;
  enum?: string[];
  /** what it does, for the Laser Device Editor */
  hint?: string;
}

export interface Limit {
  min?: number;
  max?: number;
}

/** A named set of the driver's own code paths (§6.3): the built-in profile it starts from, and its protocol family. */
export interface DriverProfile {
  base: string;
  family?: string;
}

export interface DriverDescriptor {
  id: string;
  /** raised when the driver gains something devices can ask for (a device's `minDriverVersion`) */
  version: number;
  name: string;
  controller: Controller;
  motion: Motion[];
  kinds: LaserKind[];
  links: DeviceLink[];
  /** the built-in profile a device starts from, by laser kind (drivers without `profiles`) */
  baseByKind?: Partial<Record<LaserKind, string>>;
  /** named profiles; a device picks one with `driver.settings.profile` */
  profiles?: Record<string, DriverProfile>;
  layerFields: {
    /** shown for every laser on this driver (LASER_FIELDS not listed here are left out) */
    default: string[];
    /** shown for lasers of a kind or motion on this driver (the F2 Ultra's two sources, xTool air strength…) */
    when?: { kind?: LaserKind[]; motion?: Motion; show: string[] }[];
    /** a device switches these on with `layerFields.show` */
    optional: string[];
    /** what the controller accepts; a device's `ranges` may only narrow them */
    limits: Record<string, Limit>;
    /** the source's settings (frequency, Q-pulse) sit with Speed rather than below the fill settings */
    sourceFirst?: boolean;
  };
  settings: Record<string, SettingSpec>;
}

/** Fields only some lasers have: shown only where a driver or device lists them (and Z only with a Z axis). Every
 *  other standard field shows on every laser unless a device hides it. */
export const LASER_FIELDS = ["frequency", "qPulse", "laserSource", "airLevel", "zOffset", "zStep", "wobble"];

/** Layer field keys every driver shares (the `Layer` settings in the layer pane). */
export const STANDARD_FIELDS = [
  "speed", "power", "powerMin", "passes", "interval", "scanAngle", "overscan", "bidir", "dither", "airAssist",
  "airLevel", "zOffset", "zStep", "frequency", "qPulse", "laserSource", "wobble", "crosshatch", "tabs", "overcut",
  "leadIn", "perforate",
];

const n = (min?: number, max?: number, hint?: string): SettingSpec => ({ type: "number", min, max, hint });
const b = (hint?: string): SettingSpec => ({ type: "boolean", hint });

/** The galvo card settings JCZ and BSL share (LightBurn's galvo pages). The lens field and corrections come from
 *  `corrections.lens`; the frequency range and top speed from `layerFields.ranges`. */
const GALVO_SETTINGS: Record<string, SettingSpec> = {
  maxRate: n(1, undefined, "Top travel speed, mm/min (time estimates)"),
  offsetX: n(), offsetY: n(), angle: n(-360, 360),
  galvo2IsX: b("Galvo 2 moves X"),
  galvo1: { type: "object" }, galvo2: { type: "object" },
  frameSpeed: n(1), jumpSpeed: n(1),
  minJumpDelay: n(0), maxJumpDelay: n(0), jumpDistanceLimit: n(0),
  laserOnDelay: n(), laserOffDelay: n(), endDelay: n(), polygonDelay: n(),
  pwm: b(), fiberType: { type: "string" }, qPulse: b(),
  tickle: b(), ticklePulseUs: n(0), tickleKhz: n(0),
  fpk: b("First pulse killer"), fpkStartPower: n(0, 100), fpkIncrement: n(0),
  redDotOffsetX: n(), redDotOffsetY: n(), redDotScaleX: n(), redDotScaleY: n(),
};

const GALVO_FIELDS = ["speed", "power", "passes", "frequency", "interval", "scanAngle", "crosshatch", "wobble"];
const Z = ["zOffset", "zStep"];
const GALVO_BASES: Partial<Record<LaserKind, string>> = { fiber: "fiber-30w", mopa: "mopa-60w", uv: "uv-5w" };

const XTOOL_SETTINGS: Record<string, SettingSpec> = {
  homeFirst: b("Home first and use absolute coordinates"),
  camera: { type: "string", hint: "A JSON file in the package: camera targets, red dot and Measure data measured on a real machine" },
};
const XTOOL_FIELDS = { default: ["speed", "power", "passes", "interval", "scanAngle", "bidir", "airAssist"], optional: Z, limits: { power: { min: 0, max: 100 } } };

export const DRIVERS: DriverDescriptor[] = [
  {
    id: "grbl", version: 1, name: "GRBL / grblHAL / FluidNC", controller: "grbl",
    motion: ["gantry"], kinds: ["diode", "co2"], links: ["usb", "wifi", "ethernet", "file"],
    baseByKind: { diode: "diode-10w", co2: "co2-60w" },
    layerFields: {
      default: ["speed", "power", "powerMin", "passes", "interval", "scanAngle", "overscan", "bidir", "dither", "airAssist", "tabs", "overcut", "leadIn", "perforate"],
      optional: [...Z, "airLevel"],
      limits: { power: { min: 0, max: 100 }, speed: { min: 0 } },
    },
    settings: {
      sMax: n(1, 100000, "The S value that means full power ($30)"),
      maxRate: n(1), accel: n(1), baud: n(1200, 4000000),
      dynamicPower: b("M4: power follows speed"), arcFitting: b("Send arcs as G2/G3"),
      homeOnConnect: b(), zReverse: b("Deeper focus is +Z"),
      gcode: { type: "object" },
    },
  },
  {
    id: "jcz", version: 1, name: "JCZ (EZCAD) galvo card", controller: "bjjcz",
    motion: ["galvo"], kinds: ["fiber", "mopa", "uv"], links: ["usb"],
    baseByKind: GALVO_BASES,
    layerFields: {
      default: [...GALVO_FIELDS, "qPulse"], optional: Z,
      limits: { power: { min: 0, max: 100 }, frequency: { min: 1, max: 4000 }, qPulse: { min: 1, max: 65535 }, speed: { min: 1, max: 20000 } },
      sourceFirst: true,
    },
    settings: GALVO_SETTINGS,
  },
  {
    id: "bsl", version: 1, name: "BSL galvo card", controller: "bsl",
    motion: ["galvo"], kinds: ["fiber", "mopa", "uv", "co2"], links: ["usb"],
    baseByKind: { ...GALVO_BASES, co2: "commarker-cox" },
    layerFields: {
      default: GALVO_FIELDS, optional: ["qPulse", ...Z],
      when: [{ kind: ["mopa", "uv"], show: ["qPulse"] }],
      limits: { power: { min: 0, max: 100 }, frequency: { min: 1, max: 4000 }, speed: { min: 1, max: 20000 } },
    },
    settings: GALVO_SETTINGS,
  },
  {
    id: "xtool-v2", version: 1, name: "xTool (V2: X1, P2, P3, F-series, M-series)", controller: "xtool",
    motion: ["gantry", "galvo"], kinds: ["diode", "co2", "fiber", "mopa", "uv"], links: ["usb", "wifi", "ethernet"],
    profiles: {
      x1: { base: "xtool-x1", family: "xtool-v2" },
      p2: { base: "xtool-p2", family: "xtool-v2" },
      p3: { base: "xtool-p2", family: "xtool-v2" },
      f1: { base: "xtool-f1", family: "xtool-v2" },
      f2: { base: "xtool-f2", family: "xtool-v2" },
      "f2-ultra": { base: "xtool-f2ultra", family: "xtool-v2" },
      "f2-ultra-uv": { base: "xtool-f2ultra-uv", family: "xtool-v2" },
      m1: { base: "xtool-m1", family: "xtool-v2" },
      m2: { base: "xtool-m2", family: "xtool-v2" },
    },
    layerFields: {
      ...XTOOL_FIELDS,
      when: [
        { motion: "galvo", show: ["frequency", "wobble"] },
        // the F2 Ultra: a MOPA and a diode, picked per layer; the MOPA takes a pulse width
        { motion: "galvo", kind: ["mopa"], show: ["qPulse", "laserSource"] },
        // network gantry lasers set the air assist strength per layer
        { motion: "gantry", show: ["airLevel"] },
      ],
    },
    settings: XTOOL_SETTINGS,
  },
  {
    id: "xtool-d", version: 1, name: "xTool D-series", controller: "xtool",
    motion: ["gantry"], kinds: ["diode"], links: ["usb", "wifi"],
    profiles: { d1pro: { base: "xtool-d1pro", family: "xtool-d" } },
    layerFields: XTOOL_FIELDS,
    settings: XTOOL_SETTINGS,
  },
  {
    id: "xtool-s1", version: 1, name: "xTool S1", controller: "xtool",
    motion: ["gantry"], kinds: ["diode"], links: ["usb"],
    profiles: { s1: { base: "xtool-s1", family: "xtool-s1" } },
    layerFields: XTOOL_FIELDS,
    settings: XTOOL_SETTINGS,
  },
];

export const driverById = (id: string): DriverDescriptor | undefined => DRIVERS.find((d) => d.id === id);

/** The driver a laser runs on (from its controller and protocol family). */
export function driverOf(m: { controller?: string; family?: string } | null | undefined): DriverDescriptor | undefined {
  switch (m?.controller) {
    case "grbl": return driverById("grbl");
    case "bjjcz": return driverById("jcz");
    case "bsl": return driverById("bsl");
    case "xtool": return driverById(m.family === "xtool-d" ? "xtool-d" : m.family === "xtool-s1" ? "xtool-s1" : "xtool-v2");
    default: return undefined;
  }
}

/** The laser-specific fields a driver shows for a kind and motion of laser, before the device's own changes. */
export function driverFields(d: DriverDescriptor | undefined, kind?: string, motion?: string): Set<string> {
  if (!d) return new Set();
  const out = new Set(d.layerFields.default);
  for (const w of d.layerFields.when ?? [])
    if ((!w.kind || w.kind.includes(kind as LaserKind)) && (!w.motion || w.motion === motion)) w.show.forEach((k) => out.add(k));
  return out;
}
