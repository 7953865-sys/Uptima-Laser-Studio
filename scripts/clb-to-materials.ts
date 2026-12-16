// A manufacturer's LightBurn material library (.clb) as a device's materials file (docs/PIDEV.md §9): read with
// PiLight's own LightBurn reader (`importLightBurn`), each setting kept only where it differs from the layer defaults.
// The .clb itself stays outside git (~/Developer/materials, SOURCES.md there).
//   npm run -s clb-to-materials -- <library.clb> <devices/<id>/materials/<name>.json>
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DEFAULT_SETTINGS, importLightBurn } from "../src/lib/library";

const [src, out] = process.argv.slice(2);
if (!src || !out) {
  console.error("Usage: clb-to-materials <library.clb> <materials.json>");
  process.exit(1);
}
const xml = readFileSync(src, "utf8").replace(/^﻿/, "");
const { entries, skipped } = importLightBurn(xml, null);
const defaults = DEFAULT_SETTINGS as unknown as Record<string, unknown>;
const list = entries.map((e) => {
  const settings: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(e.settings)) if (v !== undefined && v !== defaults[k]) settings[k] = v;
  return { material: e.material, thickness: e.thickness, name: e.name, ...(e.cut ? { cut: true } : {}), settings, tested: false };
});
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify(list, null, 1) + "\n");
console.log(`${out}: ${list.length} settings${skipped ? ` (${skipped} skipped)` : ""}`);
