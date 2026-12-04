// Lasers shared by PiLight users (Share This Laser…), checked and dropped into ./contributed/ as JSON files:
// they join the Add Laser wizard's Manufacturer / Model list. Vite gathers the files at build time; outside
// Vite (esbuild test scripts) there are none.
import { isSharedLaser, type SharedLaser } from "./sharedLasers";

let files: Record<string, unknown> = {};
try {
  files = import.meta.glob("./contributed/*.json", { eager: true, import: "default" });
} catch {
  files = {};
}

export const CONTRIBUTED: SharedLaser[] = Object.values(files).filter(isSharedLaser);
