// The laser devices PiLight ships: devices/<id>/ folders in the repo (device.json and the JSON files it refers to),
// gathered by Vite at build time. Outside Vite (esbuild test scripts) there are none; scripts/test-devices.ts reads
// the folders itself.
import type { Device } from "./load";

let files: Record<string, unknown> = {};
try {
  files = import.meta.glob("../../../devices/*/**/*.json", { eager: true, import: "default" });
} catch {
  files = {};
}

/** The shipped devices, unchecked (laserCatalog.ts checks them). */
export function shippedDevices(list: Record<string, unknown> = files): Device[] {
  const out: Device[] = [];
  for (const [path, json] of Object.entries(list)) {
    const m = path.match(/devices\/([^/]+)\/device\.json$/);
    if (!m) continue;
    const root = path.slice(0, path.length - "device.json".length);
    out.push({ json, read: (p) => list[root + p.replace(/^\.\//, "")], source: "shipped" });
  }
  return out;
}
