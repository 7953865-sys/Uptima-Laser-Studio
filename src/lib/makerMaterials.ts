// The manufacturer's material settings that come with a laser's device file (docs/PIDEV.md §9): Add Laser puts them
// in the new laser's library, and Material Library ▸ Manufacturer's Settings brings them to a laser set up before
// they shipped (device updates don't touch the library). Each comes in untested, with where it came from in its notes.
import { LASER_CATALOG, type CatalogModel } from "./laserCatalog";
import { DEFAULT_SETTINGS, entryId, suitsLaser } from "./library";
import { addEntries, libraryEntries } from "./libraryActions";
import type { Machine } from "./types";

/** The catalog model a laser was set up from: by its device file (and lens/variant), else by manufacturer and model */
function modelOf(m: Machine): CatalogModel | undefined {
  const all = LASER_CATALOG.flatMap((c) => c.models);
  const byDevice = m.device && all.find((x) => x.device?.id === m.device!.id && (x.device.variant ?? "") === (m.device!.variant ?? ""));
  return byDevice || LASER_CATALOG.find((c) => c.maker.toLowerCase() === (m.maker ?? "").toLowerCase())?.models.find((x) => x.model === m.model);
}

/** The manufacturer's settings for this laser's power and lens, and where they came from; null when there are none */
export function makerMaterialsFor(m: Machine | null | undefined) {
  if (!m) return null;
  const cm = modelOf(m);
  const list = cm?.makerMaterials?.byPower[m.watts ?? 0];
  return list?.length ? { source: cm!.makerMaterials!.source, list } : null;
}

const keyOf = (e: { material: string; thickness: number | null; name?: string; settings: { mode?: string } }) =>
  `${e.material.toLowerCase()}\t${e.thickness ?? ""}\t${(e.name ?? "").toLowerCase()}\t${e.settings.mode ?? DEFAULT_SETTINGS.mode}`;

/** Adds the manufacturer's settings to this laser's library, skipping any it already has (same material, thickness,
 *  name and type, filed under this laser or its model). Returns how many were added and how many it had already; null when the laser has none. */
export function addMakerMaterials(m: Machine): { added: number; had: number } | null {
  const set = makerMaterialsFor(m);
  if (!set) return null;
  const have = new Set(libraryEntries().filter((e) => (e.machineId || e.model) && suitsLaser(e, m)).map((e) => keyOf(e)));
  const fresh = set.list.filter((e) => !have.has(keyOf({ ...e, settings: { ...DEFAULT_SETTINGS, ...e.settings } })));
  const now = new Date().toISOString();
  addEntries(fresh.map((e) => ({
    ...e, settings: { ...DEFAULT_SETTINGS, ...e.settings }, id: entryId(), machineId: m.id, machineName: m.name, tested: false,
    source: "lightburn" as const, created: now, updated: now,
    notes: [e.notes, `${set.source}, ${m.watts} W. Check it on a scrap first.`].filter(Boolean).join(" "),
  })));
  return { added: fresh.length, had: set.list.length - fresh.length };
}
