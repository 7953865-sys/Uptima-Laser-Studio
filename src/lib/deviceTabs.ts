// Laser Settings tabs. The dialog shows every tab whose `showFor` accepts the laser,
// in `order`. PiLight's own tabs register in MachineDialog.tsx; a laser's maker adds
// pages in two ways:
//  - a page described as data (`MakerPage`): sections of fields, shipped with the
//    laser's catalog entry (`CatalogModel.pages`) and later with its plug-in. No code;
//    PiLight draws it and saves the values with the laser (`Machine.makerSettings`).
//  - a page with its own code (`registerDeviceTab`), for what a list of fields can't do.
import type { ReactNode } from "react";
import type { Machine } from "./types";
import { LASER_CATALOG } from "./laserCatalog";

export interface DeviceTabProps {
  m: Machine;
  up: (p: Partial<Machine>) => void;
}

export interface DeviceTab {
  id: string;
  label: string;
  /** PiLight's own tabs use 10–90; manufacturers' pages come after */
  order: number;
  showFor: (m: Machine) => boolean;
  Page: (p: DeviceTabProps) => ReactNode;
}

const registered: DeviceTab[] = [];

/** Add a tab (replaces one with the same id). */
export function registerDeviceTab(t: DeviceTab) {
  const i = registered.findIndex((x) => x.id === t.id);
  if (i >= 0) registered[i] = t;
  else registered.push(t);
}

// ---- pages described as data

export interface MakerField {
  /** saved under this name (unique on the page) */
  key: string;
  label: string;
  kind: "number" | "text" | "toggle" | "choice" | "gcode";
  /** shown after a number ("mm", "%", "µs" …) */
  unit?: string;
  /** tooltip */
  hint?: string;
  min?: number;
  max?: number;
  step?: number;
  /** "choice": [value, label] */
  options?: [string, string][];
  default?: number | string | boolean;
}

export interface MakerSection {
  title: string;
  /** a line of plain text under the title */
  note?: string;
  /** 2 = the right-hand column */
  column?: 1 | 2;
  fields: MakerField[];
}

export interface MakerPage {
  /** saved under this name; keep it the same between versions */
  id: string;
  /** tab label */
  label: string;
  sections: MakerSection[];
}

const EMPTY: Record<MakerField["kind"], number | string | boolean> = { number: 0, text: "", toggle: false, choice: "", gcode: "" };

/** A field's value on this laser: what the user set, else the manufacturer's default. */
export function makerValue(m: Machine, page: string, f: MakerField): number | string | boolean {
  return m.makerSettings?.[page]?.[f.key] ?? f.default ?? (f.kind === "choice" ? f.options?.[0]?.[0] ?? "" : EMPTY[f.kind]);
}

/** The change that sets one field. */
export function setMakerValue(m: Machine, page: string, key: string, v: number | string | boolean): Partial<Machine> {
  return { makerSettings: { ...m.makerSettings, [page]: { ...m.makerSettings?.[page], [key]: v } } };
}

/** The manufacturer's pages for a laser added from the catalog (by maker and model). */
export function makerPagesFor(m: { maker?: string; model?: string } | null | undefined): MakerPage[] {
  if (!m?.maker || !m.model) return [];
  return LASER_CATALOG.find((c) => c.maker === m.maker)?.models.find((x) => x.model === m.model)?.pages ?? [];
}

/** Every tab for this laser, in order: registered ones, then the manufacturer's pages (`asTab` draws those). */
export function deviceTabsFor(m: Machine, asTab: (p: MakerPage, order: number) => DeviceTab): DeviceTab[] {
  const ids = new Set<string>();
  const out: DeviceTab[] = [];
  for (const t of [...registered.filter((t) => t.showFor(m)), ...makerPagesFor(m).map((p, i) => asTab(p, 100 + i))]) {
    if (ids.has(t.id)) continue;
    ids.add(t.id);
    out.push(t);
  }
  return out.sort((a, b) => a.order - b.order);
}
