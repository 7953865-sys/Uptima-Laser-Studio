// PiLight's online list of laser devices (docs/PIDEV.md §10.1): what device_index.rs returns after checking its
// signature, and how each listed device compares with the lasers PiLight already has.
import { LASER_CATALOG } from "../laserCatalog";
import { newer } from "./load";

/** Who sent a package: a manufacturer (named in PiLight's signed list), or PiLight itself. */
export type OnlineFrom = { kind: "manufacturer"; name: string } | { kind: "pilight" };

export interface OnlineEntry {
  id: string;
  manufacturer: string;
  model: string;
  version: string;
  kind?: string;
  motion?: string;
  driver?: string;
  /** its versions' names (lens sizes, work areas …), if it has several */
  versions?: string[];
  about?: string;
  verified?: boolean;
  from: OnlineFrom;
  file: string;
  size: number;
  sha256: string;
}

export interface OnlineIndex {
  format: 1;
  packages: OnlineEntry[];
}

/** "new": PiLight doesn't have it; "update": it has an older version; "have": this version or a newer one. */
export function onlineState(e: Pick<OnlineEntry, "id" | "version">, catalog = LASER_CATALOG): { state: "new" | "update" | "have"; have?: string } {
  const have = catalog.flatMap((c) => c.models).find((m) => m.device?.id === e.id)?.device?.version;
  if (!have) return { state: "new" };
  return { state: newer(e.version, have) > 0 ? "update" : "have", have };
}

/** "from ComMarker" or "from PiLight", for showing. */
export const fromLabel = (f: OnlineFrom | undefined) => (f?.kind === "manufacturer" ? `from ${f.name}` : "from PiLight");
