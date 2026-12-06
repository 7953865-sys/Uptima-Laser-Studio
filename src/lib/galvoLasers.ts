// Galvo lasers on the two USB cards PiLight drives: JCZ (EZCAD2, LightBurn "JCZFiber") and BSL ("BSLFiber").
// Model names and lens sizes from Bernie's catalog (2026-12-05, with the user's OK) and makers' / LightBurn pages;
// each laser's card was checked from makers' manuals and LightBurn forum reports. Left out: EZCAD3 cards (Thunder
// Aurora 8 PRO), and lasers whose card couldn't be found (WorldStarTech MOPA, AtomStack P2, ComMarker Titan 2). The Omni X is BSL (the user, 2026-12-05).
//
// Burning: JCZ fiber and MOPA burn with power, frequency and (MOPA) pulse width from the published EZCAD command
// list (the user, 2026-12-05; untested on a laser, so first runs are held to 20 % power until Test OK…); JCZ UV as
// recorded on the Omni 1. On BSL only the COX's RF CO2 is known: fiber, MOPA and UV there refuse to burn until
// someone records the maker's software setting the power (Rust `Machine::power_unknown`). Lens sizes not all confirmed: Field calibration
// (Laser Settings ▸ Advanced) corrects them, and a manufacturer's EZCAD files load in Add Laser.
import type { CatalogMaker, CatalogModel } from "./laserCatalog";
import type { LaserKind } from "./types";
import b6150 from "./lensFiles/commarker-b6-150.json";
import titan110 from "./lensFiles/commarker-titan1-110.json";
import titan200 from "./lensFiles/commarker-titan1-200.json";
import titanMaterials from "./lensFiles/commarker-titan1-materials.json";
import type { SharedMaterial } from "./sharedLasers";

type Card = "jcz" | "bsl";
/** [model, card, source, powers (W), lens field mm, lens label for multi-lens models?] */
type Row = [string, Card, LaserKind, number[], number, string?];

const BASE: Record<Card, Record<string, string>> = {
  jcz: { fiber: "fiber-30w", mopa: "mopa-60w", uv: "commarker-omni1" },
  bsl: { fiber: "commarker-cox", mopa: "commarker-cox", uv: "commarker-cox" },
};

const BLOCKED = "Connects and frames. PiLight doesn't know how its card sets the power of this source yet, so it won't burn until that's recorded (Help ▸ Test My Laser).";
const JCZ_FIBER = "Power, frequency and Q-pulse haven't been tried on one of these yet: first runs are held to 20% power until you confirm it works (Laser Settings ▸ Test OK…).";
const OMNI_X = "UV galvo like the Omni 1 (fixed power: speed and frequency), on a BSL card. Connects and frames. PiLight doesn't know how the BSL card drives a UV source yet, so it won't burn until that's recorded (Help ▸ Test My Laser).";
const UV_NOTE = "UV galvo on a JCZ (EZCAD) card, driven like the ComMarker Omni 1. Run Field calibration in Laser Settings ▸ Advanced to make it exact.";

const ROWS: Record<string, Row[]> = {
  ComMarker: [
    ["B4 (110 mm lens)", "jcz", "fiber", [20, 30, 50, 60, 100], 110, "110 mm lens"],
    ["B4 (200 mm lens)", "jcz", "fiber", [20, 30, 50, 60, 100], 200, "200 mm lens"],
    ["B4 MOPA (110 mm lens)", "jcz", "mopa", [20, 30, 60, 100], 110, "110 mm lens"],
    ["B4 MOPA (200 mm lens)", "jcz", "mopa", [20, 30, 60, 100], 200, "200 mm lens"],
    ["B6 MOPA (110 mm lens)", "jcz", "mopa", [20, 30], 110, "110 mm lens"],
    ["B6 MOPA (150 mm lens)", "jcz", "mopa", [60], 170, "150 mm lens"],
    ["Titan 1 (110 mm lens)", "jcz", "mopa", [60, 100, 200], 122.5, "110 mm lens"],
    ["Titan 1 (200 mm lens)", "jcz", "mopa", [60, 100, 200], 220, "200 mm lens"],
    ["Titan 1 (300 mm lens)", "jcz", "mopa", [60, 100, 200], 300, "300 mm lens"],
    ["Omni X (70 mm lens)", "bsl", "uv", [6, 12], 80, "70 mm lens"],
    ["Omni X (150 mm lens)", "bsl", "uv", [6, 12], 165, "150 mm lens"],
  ],
  Monport: [
    ["GP20", "jcz", "fiber", [20], 110],
    ["GP30", "jcz", "fiber", [30], 150],
    ["GP50", "jcz", "fiber", [50], 200],
    ["GI20 MOPA", "jcz", "mopa", [20], 110],
    ["GI30 MOPA", "jcz", "mopa", [30], 150],
    ["GI60 MOPA", "jcz", "mopa", [60], 200],
    ["GA MOPA (GA30 / GA60 / GA100)", "bsl", "mopa", [30, 60, 100], 175],
    ["GM Pro MOPA (GM30 / GM60 Pro)", "bsl", "mopa", [30, 60], 110],
  ],
  Cloudray: [
    ["QS-30", "jcz", "fiber", [30], 110],
    ["MP-60 MOPA", "jcz", "mopa", [60], 300],
    ["UV-5", "jcz", "uv", [5, 3], 110],
  ],
  OMTech: [
    ["Galvo 20 W (autofocus)", "jcz", "fiber", [20], 110],
    ["Galvo 30 W / 50 W (autofocus)", "jcz", "fiber", [30, 50], 150],
    ["MOPA 60 W (autofocus)", "jcz", "mopa", [60], 150],
  ],
  "Thunder Laser": [
    ["Aurora 8 Fiber (110 mm lens)", "jcz", "fiber", [20, 50], 110, "110 mm lens"],
    ["Aurora 8 Fiber (150 mm lens)", "jcz", "fiber", [20, 50], 150, "150 mm lens"],
    ["Aurora 8 MOPA (110 mm lens)", "jcz", "mopa", [60, 100], 110, "110 mm lens"],
    ["Aurora 8 MOPA (150 mm lens)", "jcz", "mopa", [60, 100], 150, "150 mm lens"],
    ["Aurora Lite", "jcz", "fiber", [50], 150],
    ["Aurora UV (110 mm lens)", "jcz", "uv", [5], 110, "110 mm lens"],
    ["Aurora UV (150 mm lens)", "jcz", "uv", [5], 150, "150 mm lens"],
  ],
  Gweike: [
    ["G2 / G2 Pro (110 mm lens)", "bsl", "fiber", [20, 30, 50], 110, "110 mm lens"],
    ["G2 / G2 Pro (150 mm lens)", "bsl", "fiber", [20, 30, 50], 150, "150 mm lens"],
  ],
  Atomstack: [["M4", "bsl", "fiber", [20], 70]],
};

/** Work area where it isn't the lens field: the Omni X has the Omni 1's lenses (150 mm reaches 165, 70 mm reaches 80). */
const WORK: Partial<Record<string, number>> = { "Omni X (70 mm lens)": 70, "Omni X (150 mm lens)": 150, "B6 MOPA (150 mm lens)": 150,
  "Titan 1 (110 mm lens)": 110, "Titan 1 (200 mm lens)": 200 };
/** ComMarker's MOPA markcfg7 values: 1–4000 kHz, galvo 2 is X, red light 3000 mm/s, up to 10000 mm/s, tickle and
 *  first pulse killer on; nothing reversed or distorted. */
const COMMARKER_MOPA = { galvo2IsX: true, minFreqKhz: 1, maxFreqKhz: 4000, frameSpeed: 3000, maxSpeed: 10000, tickle: true, fpk: true };
/** Galvo settings beyond the base's: the Omni X is a fixed-power UV like the Omni 1 (the user, 2026-12-05), so its
 * Omni 1 values (20–40 kHz, Q-pulse, frame 3000 / jumps 4000 mm/s) rather than the COX's CO2 PWM. */
const GALVO: Partial<Record<string, object>> = {
  ...Object.fromEntries(["Omni X (70 mm lens)", "Omni X (150 mm lens)"].map((m) => [m,
    { minFreqKhz: 20, maxFreqKhz: 40, qPulse: true, frameSpeed: 3000, jumpSpeed: 4000 }])),
  // ComMarker's markcfg7 for the B6 MOPA, 150 mm lens (the user's B6 EZCAD folder, 2026-12-05) and the Titan 1's 110
  // and 200 mm lenses (ComMarker's Titan 1 EZCAD folders, from the user, 2026-12-05): all the same apart from the field
  ...Object.fromEntries(["B6 MOPA (150 mm lens)", "Titan 1 (110 mm lens)", "Titan 1 (200 mm lens)"].map((m) => [m, COMMARKER_MOPA])),
};
/** The maker's lens corrections (.cor) shipped with a model (src/lib/lensFiles). */
const COR: Partial<Record<string, unknown>> = {
  "B6 MOPA (150 mm lens)": b6150.cor, "Titan 1 (110 mm lens)": titan110.cor, "Titan 1 (200 mm lens)": titan200.cor,
};

/** The maker's material settings, by lens model and watts: ComMarker's LightBurn libraries for the Titan 1 (60 and
 *  100 W; none for 200 W), one per lens (the user, 2026-12-05). */
const titanLens = (lens: "110" | "200" | "300") => ({
  source: `ComMarker's LightBurn library for the ${lens} mm lens`,
  byPower: titanMaterials[lens] as unknown as Record<number, SharedMaterial[]>,
});
const MAKER_MATERIALS: Partial<Record<string, CatalogModel["makerMaterials"]>> = {
  "Titan 1 (110 mm lens)": titanLens("110"), "Titan 1 (200 mm lens)": titanLens("200"), "Titan 1 (300 mm lens)": titanLens("300"),
};
const MATERIALS_NOTE = "ComMarker's material settings for 60 W and 100 W come with it.";

const COR_NOTE = "Comes set up with ComMarker's own lens corrections and settings (from the EZCAD software shipped with it).";

const NOTES: Partial<Record<string, string>> = {
  "Thunder Laser": "Not the Aurora 8 PRO: that one has an EZCAD3 card, which PiLight can't drive.",
};

/** The JCZ and BSL galvo lasers, ready to merge into the catalog. */
export const GALVO_LASERS: CatalogMaker[] = Object.entries(ROWS).map(([maker, rows]) => ({
  maker,
  models: rows.map(([model, card, kind, powers, field, variant]): CatalogModel => {
    const what = `${kind === "mopa" ? "MOPA" : kind === "uv" ? "UV" : "Fiber"} galvo on a ${card === "bsl" ? "BSL" : "JCZ (EZCAD)"} card.`;
    const note = [kind === "uv" ? (card === "jcz" ? UV_NOTE : OMNI_X) : `${what} ${card === "jcz" ? JCZ_FIBER : BLOCKED}`, COR[model] ? COR_NOTE : "", MAKER_MATERIALS[model] ? MATERIALS_NOTE : "", NOTES[maker]].filter(Boolean).join(" ");
    return {
      model,
      base: BASE[card][kind],
      powers,
      patch: {
        kind, bedW: WORK[model] ?? field, bedH: WORK[model] ?? field,
        ...(kind === "uv" ? { fixedPower: true } : {}),
        // the base's lens corrections and calibration are the Omni 1's own: not for another laser
        galvo: { fieldSize: field, ...(card === "bsl" ? { pwm: false } : {}), ...GALVO[model], cor: COR[model], correction: undefined } as never,
      },
      note,
      ...(MAKER_MATERIALS[model] ? { makerMaterials: MAKER_MATERIALS[model] } : {}),
      ...(variant ? { group: model.replace(/ \(\d+ mm lens\)$/, ""), variant } : {}),
    };
  }),
}));
