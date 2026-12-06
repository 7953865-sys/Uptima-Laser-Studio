// GRBL lasers (mostly diode gantries) for the Add Laser wizard's catalog.
// Model names and work areas were read from Bernie's laser catalog (2026-12-05, with the user's OK); each brand was
// checked to run GRBL-compatible firmware (GRBL 1.1, Ortur OLF, ESP32 / MKS DLC32 GRBL) from manufacturers' manuals and
// LightBurn's GRBL device pages. Left out on purpose: galvos (AtomStack P2, Sculpfun G9), CO2 machines on Ruida,
// proprietary systems (LaserPecker, FLUX, Emblaser, Snapmaker 2.0 / Artisan), CNC laser modules, and models whose
// controller couldn't be confirmed (AtomStack Wand / Wand Mini / Flex / P3 Pro / AE85, BlazeX M2 Pro, FABOOL).
// Every one starts from the generic GRBL diode profile; the work area the laser reports ($130/$131) wins when found.
// If one doesn't work, people report it (Help ▸ Report a Problem…).
import type { CatalogMaker, CatalogModel } from "./laserCatalog";

/** [model, width mm, depth mm, powers (W, first = default; [] = not known), note?] */
type Row = [string, number, number, number[], string?];

const NEJE = "Switch it to GRBL mode first (NEJE's app can switch it away from GRBL).";
const A1C = "Connect it by USB: its Wi-Fi uses Creality's own job upload, not GRBL.";
const APP_WIFI = "Connect it by USB: its Wi-Fi is for the manufacturer's phone app.";

const ROWS: Record<string, Row[]> = {
  Acmer: [
    ["S1", 130, 130, [2.5, 6]],
    ["P1", 400, 410, [10]],
    ["P1 (20 W)", 390, 385, [20]],
    ["P1 S Pro", 380, 370, [6, 10]],
    ["P2", 420, 400, [10, 33]],
    ["P3 (24 W)", 400, 400, [24]],
    ["P3 (48 W, double laser)", 400, 390, [48]],
    ["P3 2 W IR", 400, 400, [2], "A 1064 nm infrared module, for metal and plastics."],
    ["P3 2-in-1", 400, 390, [], "Two laser modules: PiLight drives the one LightBurn calls the main laser."],
    ["X1", 800, 800, []],
    ["X1 Plus", 1250, 1250, []],
    ["X1 Ultra", 1250, 2450, []],
  ],
  AlgoLaser: [
    ["DIY Kit Mini", 300, 315, []],
    ["DIY Kit", 400, 400, [2, 20]],
    ["DIY Kit MK2", 400, 435, [5, 10]],
    ["DIY Kit MK2 Extended", 400, 800, [5, 10]],
    ["DIY Kit MK3", 400, 400, [8, 15, 20]],
    ["Alpha", 400, 400, [10, 22]],
    ["Alpha MK2", 400, 410, [10, 20]],
    ["Alpha MK2 40 W", 400, 386, [40]],
    ["Alpha MK2 Extended", 400, 825, [10, 20]],
    ["Delta 22 W", 440, 415, [22]],
    ["Delta 40 W", 425, 415, [40]],
  ],
  Atezr: [
    ["L2", 410, 410, [24, 36]],
    ["V35", 430, 430, [35]],
    ["P10", 430, 430, [10]],
  ],
  Atomstack: [
    ["A5", 410, 400, [20, 30]],
    ["A5 M30 / A5 M40", 410, 400, [30, 40]],
    ["A5 Pro", 410, 400, [40]],
    ["A5 Pro+ / A5 M50", 410, 400, [50]],
    ["A5 Pro V2", 400, 400, []],
    ["A5 Pro V2 Black / A10 Pro V2 Black / X5 Pro / X10 Pro", 410, 380, []],
    ["A5 V2 / A10 V2", 410, 400, []],
    ["A6 Pro", 360, 300, []],
    ["A10 Pro", 410, 400, [10]],
    ["A10 Pro V2", 400, 365, [10]],
    ["A12 Pro", 365, 305, [12]],
    ["A20 Pro", 400, 400, [20]],
    ["A20 Pro V2", 400, 365, [20]],
    ["A20 Max", 850, 400, [20]],
    ["A24 Pro", 365, 305, [24]],
    ["A30 Pro", 400, 400, [30]],
    ["A40 Pro", 400, 400, [40]],
    ["A40 Pro V2", 400, 392, [40]],
    ["A40 Max", 850, 400, [40]],
    ["A48 Ultra", 360, 280, [48]],
    ["A70 Pro", 500, 400, [70]],
    ["A70 Max", 850, 800, [70]],
    ["E18 Pro", 365, 305, [18]],
    ["Glacier", 800, 800, [90, 120]],
    ["K40 Max / K70 Max", 850, 800, [40, 70]],
    ["Kraft Dual", 500, 320, [20], APP_WIFI],
    ["Kraft Lite", 500, 320, [40], APP_WIFI],
    ["Maker X20 Pro / A20", 400, 400, [20]],
    ["P1", 110, 110, [5]],
    ["P1 Dual", 110, 110, [5]],
    ["P7 M30 / P7 M40", 200, 200, [30, 40]],
    ["P9 M40 / P9 M50", 220, 250, [40, 50]],
    ["S10 Pro", 410, 400, [10]],
    ["S20 Pro", 400, 400, [20]],
    ["S20 Max / S40 Max", 850, 400, [20, 40]],
    ["S30 Pro", 400, 400, [30]],
    ["S40 Pro", 400, 400, [40]],
    ["Swift", 300, 300, [7, 12]],
    ["Swift Extension", 300, 600, [7, 12]],
    ["Swift Mini", 135, 145, []],
    ["X7 Pro", 410, 400, [7]],
    ["X12 Pro", 365, 305, [12]],
    ["X20 Pro", 400, 400, [20]],
    ["X24 Pro", 365, 305, [24]],
    ["X30 Pro", 400, 400, [30]],
    ["X40 Pro", 400, 400, [40]],
    ["X40 Max", 800, 400, [40]],
    ["X70 Pro", 500, 400, [70]],
    ["X70 Max", 850, 800, [70]],
  ],
  BlazeX: [["M3 / M3 Pro", 200, 150, [3, 5, 10]]],
  Comgrow: [["Z1", 400, 400, [5, 10]]],
  Creality: [
    ["CR-Laser Falcon", 400, 415, [5, 10]],
    ["Falcon A1", 381, 305, []],
    ["Falcon A1 Pro", 358, 268, []],
    ["Falcon A1C", 150, 150, [], A1C],
    ["Falcon2", 400, 415, [22]],
    ["Falcon2 Pro", 400, 415, [22, 40]],
    ["Falcon2 Pro 60 W", 400, 400, [60]],
    ["Falcon2 Pro S", 355, 390, []],
  ],
  Elegoo: [["PhecdaLaser", 400, 400, [10, 20], APP_WIFI]],
  FoxAlien: [["LE-4040 / LE-4040 Pro", 400, 400, []]],
  IKIER: [["K1 / K1 Pro / K1 Pro Max / K1 Ultra", 410, 410, []]],
  "Laser Tree": [
    ["K1 Max", 800, 600, [60]],
    ["K1 Max Plus", 1000, 1500, [60]],
  ],
  Longer: [
    ["B1", 450, 440, [20, 30, 40]],
    ["Nano / Nano Pro", 100, 100, [6, 12], "Its USB speed is 921600 baud (PiLight sets that)."],
    ["Nano Duo", 160, 140, [], "Two lasers, blue (450 nm) and infrared (1064 nm): the Console macros switch between them. Its USB speed is 921600 baud (PiLight sets that)."],
    ["Ray5", 400, 400, [5, 10]],
    ["Ray5 (ESP32 board)", 395, 385, [5, 40]],
    ["Ray5 20 W", 400, 365, [20]],
    ["Ray5 mini / Ray5 miniS", 130, 140, []],
  ],
  Makibes: [["X1", 410, 400, [5.5]]],
  Mecpow: [
    ["X3", 410, 400, [5]],
    ["X3 Pro", 410, 400, [10]],
    ["X4", 410, 400, [22]],
    ["X4 Pro", 410, 400, [22]],
    ["X4 Pro 40 W", 400, 398, [40]],
    ["X5", 600, 600, [22]],
    ["X5 Pro", 600, 600, [33]],
  ],
  NEJE: [
    ["3 Pro", 400, 410, [], NEJE],
    ["Master 2S Max", 810, 460, [], NEJE],
    ["Master 2S Plus", 255, 440, [], NEJE],
    ["Master 3 Max", 810, 460, [], NEJE],
    ["Max 4", 750, 460, [], NEJE],
    ["Max 4 V2", 720, 450, [], NEJE],
  ],
  Ortur: [
    ["Aufero 1 (AL1)", 180, 180, []],
    ["Aufero 3 (AL3)", 400, 400, []],
    ["F10", 400, 3000, [10, 20, 40]],
    ["H10", 300, 300, [10]],
    ["H20", 420, 300, [10, 20], APP_WIFI],
    ["H20 (40 W)", 410, 275, [40], APP_WIFI],
    ["Laser Master 1", 150, 160, []],
    ["Laser Master 2", 400, 430, []],
    ["Laser Master 2 Pro", 400, 400, []],
    ["Laser Master 2 S2", 390, 410, []],
    ["Laser Master 3", 400, 400, [10]],
    ["Laser Master 3 (20 W / 40 W)", 400, 380, [20, 40]],
    ["Laser Master 3 LE", 400, 400, []],
    ["R1", 100, 100, [5]],
    ["R2", 300, 210, [10], APP_WIFI],
    ["R2 (20 W)", 300, 190, [20], APP_WIFI],
  ],
  SainSmart: [
    ["Jinsoku LC-60A", 600, 600, [5.5]],
    ["Jinsoku LE-1620", 160, 200, [5.5]],
    ["Jinsoku LE5040", 500, 400, []],
  ],
  Sculpfun: [
    ["C1", 150, 130, []],
    ["E1", 400, 320, [21]],
    ["iCube", 125, 125, [3, 5]],
    ["iCube Pro Max", 120, 120, [10]],
    ["iCube Ultra", 150, 150, []],
    ["S6 / S6 Pro", 410, 420, []],
    ["S9", 410, 420, []],
    ["S9 Pro", 410, 420, []],
    ["S10", 385, 385, [10]],
    ["S30 / S30 Pro", 380, 385, []],
    ["S30 Pro Max", 370, 360, []],
    ["S30 Ultra", 600, 620, []],
    ["S40 MAX", 830, 800, [40]],
    ["S70 MAX", 830, 800, [70]],
    ["SF-A9 / A9 Ultra", 400, 400, [40]],
  ],
  Snapmaker: [["Ray", 600, 400, [20, 40]]],
  TwoTrees: [
    ["TS1 mini", 80, 78, [1.6]],
    ["TS2", 450, 450, [10]],
    ["TS2 (20 W / 40 W)", 410, 410, [20, 40]],
    ["TS2 MAX", 450, 900, [20, 40]],
    ["TS3", 300, 200, [5, 10]],
    ["TS5", 249, 123, [7]],
    ["Totem S / TT-5.5S", 300, 300, [5.5]],
    ["TTS-20 MAX", 600, 600, [20]],
    ["TTS-20 Pro", 418, 418, [20]],
    ["TTS-25 / TTS-55", 300, 300, []],
    ["TTS-55 Pro / TTS-10 Pro", 300, 300, [5.5, 10]],
    ["TTS-55 Pro / TTS-10 Pro + extension kit", 600, 600, [5.5, 10]],
  ],
  Tyvok: [
    ["A1 Mini", 120, 130, []],
    ["Spider A1 800L", 400, 800, [10, 20]],
    ["Spider S1 4×4", 1200, 1220, []],
    ["Spider S1 4×8", 1200, 2440, []],
    ["Spider X1S 800 × 800", 800, 800, []],
    ["Spider X1S 800 × 2000", 800, 2000, []],
    ["Spider X1S Pro", 780, 1745, []],
  ],
  VEVOR: [["A7", 400, 400, [5, 10], "Some VEVOR lasers have a VigoTec controller that isn't plain GRBL: if it misbehaves, please report it."]],
  YoraHome: [["6550 / 6550 Pro", 650, 500, []]],
  Zbaitu: [["M81", 810, 460, [10, 20]]],
};

const GRBL_NOTE = "GRBL laser. PiLight reads its work area from the laser when it connects.";

/** Models whose USB speed isn't the usual 115200 (the user's Longer Nano: 921600, from Longer's LightBurn file, 2026-12-05). */
const BAUD: Record<string, number> = { "Longer Nano / Nano Pro": 921600, "Longer Nano Duo": 921600 };

/** Run on a real laser with PiLight (no "unverified" label): the user's Longer Nano Pro, 2026-12-05. */
const VERIFIED = new Set(["Longer Nano / Nano Pro"]);
/** Families verified by one model: the user's Sculpfun S30 covers all of Sculpfun's diode lasers (the user, 2026-12-05). */
const verified = (maker: string, model: string) => VERIFIED.has(`${maker} ${model}`) || maker === "Sculpfun";

/** Acmer's X1 macros (their LightBurn files, the user's, 2026-12-05): probe the bed for focus, and the work light. */
const ACMER_FOCUS = (depth: number) => `$X\n$HZ\nG21G90\nG38.2Z-${depth}F1000\nG91\nG0Z8.5\nG90`;
const ACMER_LIGHT = [
  { id: "acmer-led-on", name: "LED Open", gcode: "M145" },
  { id: "acmer-led-off", name: "LED Close", gcode: "M146" },
];

/** Makers' own starting macros (from their LightBurn files; Wi-Fi ones with network details left out). */
const MACROS: Record<string, NonNullable<CatalogModel["patch"]>["macros"]> = {
  "Acmer X1": [{ id: "acmer-focus", name: "Autofocus", gcode: ACMER_FOCUS(60) }],
  // Longer's Nano Duo file (LightBurn forum, 2026-12-05): pick the laser, then the work mode
  "Longer Nano Duo": [
    { id: "longer-ir", name: "IR 1064nm", gcode: "T1M6" },
    { id: "longer-blue", name: "BL 450nm", gcode: "T0M6" },
    { id: "longer-delay", name: "Laser Switch Delay", gcode: "G4D125" },
    { id: "longer-galvo", name: "Galvo Engraving Mode", gcode: "$nano/work/mode=1" },
    { id: "longer-single", name: "Single-Axis Mode", gcode: "$nano/work/mode=3\n$nano/work/workpiece=10.0" },
    { id: "longer-dual", name: "Dual-Axis Mode", gcode: "$nano/work/mode=4" },
  ],
  "Acmer X1 Plus": [{ id: "acmer-focus", name: "Autofocus", gcode: ACMER_FOCUS(90) }, ...ACMER_LIGHT],
  "Acmer X1 Ultra": [{ id: "acmer-focus", name: "Autofocus", gcode: ACMER_FOCUS(90) }, ...ACMER_LIGHT],
  // Longer's LightBurn file for the Nano Pro (the user's, 2026-12-05)
  "Longer Nano / Nano Pro": [
    { id: "longer-carve", name: "Switch carving mode", gcode: "$nano/work/mode=1" },
    { id: "longer-rotary", name: "Switch Rotary Extension", gcode: "$nano/work/workpiece=10\n$nano/work/mode=3" },
    { id: "longer-slide", name: "Switch Slide Extension", gcode: "$nano/work/mode=4" },
    { id: "longer-wifi", name: "Wifi reset", gcode: "$radio/mode=ap\n$wifi/begin" },
  ],
};

/** Anything else a model's own LightBurn file sets: the Acmer X1 has a motorized Z (its file, 2026-12-05). */
const EXTRA: Record<string, Partial<NonNullable<CatalogModel["patch"]>>> = {
  "Acmer X1": { zAxis: true, zReverse: true },
  "Longer Nano Duo": { zAxis: true, zReverse: true },
};

/** The GRBL makers and models (on the generic GRBL diode profile). */
export const GRBL_LASERS: CatalogMaker[] = Object.entries(ROWS).map(([maker, rows]) => ({
  maker,
  models: rows.map(([model, w, h, powers, note]): CatalogModel => ({
    model,
    base: "diode-10w",
    powers,
    patch: {
      bedW: w, bedH: h,
      ...(BAUD[`${maker} ${model}`] ? { baud: BAUD[`${maker} ${model}`] } : {}),
      ...(MACROS[`${maker} ${model}`] ? { macros: MACROS[`${maker} ${model}`] } : {}),
      ...EXTRA[`${maker} ${model}`],
    },
    note: note ? `${GRBL_NOTE} ${note}` : GRBL_NOTE,
    ...(verified(maker, model) ? { verified: true } : {}),
  })),
}));

/** A K40 CO2 laser converted to a GRBL board (MKS DLC32, FluidNC…); the stock M2 Nano board isn't GRBL. */
export const K40_GRBL: CatalogMaker = {
  maker: "K40",
  models: [{
    model: "CO2 40 W (GRBL, FluidNC, DLC32 board)",
    base: "co2-60w",
    powers: [40],
    patch: { bedW: 300, bedH: 200 },
    note: "For a K40 converted to a GRBL board. The stock M2 Nano board isn't supported. Most K40s have no homing switches: leave homing off.",
  }],
};
