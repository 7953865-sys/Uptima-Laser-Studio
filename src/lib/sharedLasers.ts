// Share This Laser: a configured laser's settings, sent to PiLight (or saved as a file) so it can join the
// Add Laser wizard's Manufacturer / Model list. Pure module (esbuild-testable).
//
// What's shared: everything that describes the model (work area, speeds, controller, connection kind,
// galvo settings, the maker's pages, macros), plus how Find My Laser can recognise it (USB numbers).
// What isn't: this computer's connection (address / port), the laser's id and name, PiLight's own field
// calibration (it belongs to one unit, not the model) and the maker's lens corrections table (the maker's
// file: only its name and field size are mentioned, people load it from the maker's USB stick).
import type { Machine } from "./types";
import type { CatalogModel } from "./laserCatalog";

export interface SharedLaser {
  format: 1;
  maker: string;
  model: string;
  /** laser power choices, watts */
  powers: number[];
  machine: Partial<Machine>;
  /** the controller card on USB, for Find My Laser */
  usb?: { vid: number; pid: number; maker: string; product: string };
  /** "jcz15.cor, 165 mm field" when the sender had the maker's lens corrections loaded */
  lensCorrections?: string;
}

/** The shareable copy of a laser. */
export function shareLaser(m: Machine, maker: string, model: string, usb?: SharedLaser["usb"]): SharedLaser {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { id, name, address, ...rest } = m as Machine & { address?: string };
  const machine: Partial<Machine> = { ...rest, maker: maker.trim(), model: model.trim() };
  delete (machine as Record<string, unknown>).virtualLaser;
  delete (machine as Record<string, unknown>).simulator;
  let lensCorrections: string | undefined;
  if (m.galvo) {
    const { correction, cor, corFile, ...g } = m.galvo as NonNullable<Machine["galvo"]> & { correction?: unknown };
    machine.galvo = { ...g, corFile: "" } as Machine["galvo"];
    if (cor) lensCorrections = `${corFile ? corFile.split(/[\\/]/).pop() + ", " : ""}${Math.round(65536 / cor.unitsPerMm)} mm field`;
    void correction;
  }
  return { format: 1, maker: maker.trim(), model: model.trim(), powers: m.watts ? [m.watts] : [], machine, ...(usb ? { usb } : {}), ...(lensCorrections ? { lensCorrections } : {}) };
}

/** A shared laser as a catalogue model. `base` is a built-in profile on the same controller, so the wizard's
 *  USB-card and network matching finds it; the shared settings override everything else. */
export function sharedModel(s: SharedLaser): CatalogModel {
  const c = s.machine.controller;
  const base = c === "bjjcz" ? "commarker-omni1" : c === "bsl" ? "commarker-cox" : c === "xtool" ? "xtool-d1pro" : s.machine.motion === "galvo" ? "fiber-30w" : "diode-10w";
  return {
    model: s.model,
    base,
    powers: s.powers,
    patch: s.machine,
    note: `Shared by a PiLight user.${s.lensCorrections ? " Load the maker's settings and lens corrections from its USB stick in Laser Settings ▸ Advanced." : ""}`,
  };
}

/** Is this a shared-laser file? */
export function isSharedLaser(v: unknown): v is SharedLaser {
  const o = v as SharedLaser;
  return !!o && o.format === 1 && typeof o.maker === "string" && typeof o.model === "string" && !!o.machine && typeof o.machine === "object";
}
