// Find my Laser: which devices match what was found (docs/PIDEV.md §11.1). A device says how to recognise its laser
// in `connect`: USB ids (`usb.ids`), words in a GRBL board's banner (`grblBanner`), and the start of its network name
// (`wifi` / `ethernet` `discover.nameStartsWith`), and what the laser says it is when asked (`reportsAs`: a newer
// xTool's machineType; else its model name). Ids many lasers share (a common galvo card) only narrow the list.
import type { CatalogMaker, CatalogModel } from "../laserCatalog";

/** What Find my Laser saw: a USB device's ids, what a GRBL board said ($I, its banner), a network name. */
export interface Seen {
  usb?: { vid: number; pid: number };
  said?: string;
  netName?: string;
  /** what the laser answered when asked which model it is (a newer xTool's machineType: "P3", "GS004") */
  reports?: string;
}

/** A model name compared loosely: no "xTool" in front, no spaces or punctuation, any case. */
const plain = (x: string) => x.toLowerCase().replace(/^\s*xtool\s*/, "").replace(/[^a-z0-9]+/g, "");

/** Does this device's laser answer `reported` when asked? Its `connect.reportsAs`, else one of its model's names
 *  ("P2 / P2S" is two). */
export function reportsAs(model: CatalogModel, reported: string): boolean {
  const r = plain(reported);
  if (!r) return false;
  const said = model.device?.connect?.reportsAs;
  if (Array.isArray(said) && said.some((x: unknown) => typeof x === "string" && plain(x) === r)) return true;
  return model.model.split(" / ").some((n) => plain(n) === r);
}

export interface Match {
  maker: string;
  model: CatalogModel;
  /** what matched, for showing ("its USB ids", "“OLF” in what it says") */
  why: string;
}

const hex = (s: unknown) => (typeof s === "string" ? parseInt(s, 16) : NaN);

/** Every catalog laser whose device recognises what was seen. */
export function devicesMatching(makers: CatalogMaker[], seen: Seen): Match[] {
  const out: Match[] = [];
  const said = (seen.said ?? "").toLowerCase();
  const net = (seen.netName ?? "").toLowerCase();
  for (const mk of makers) {
    for (const model of mk.models) {
      const cn = model.device?.connect;
      if (!cn) continue;
      let why = "";
      if (seen.usb && Array.isArray(cn.usb?.ids) && cn.usb.ids.some((i: { vid: string; pid: string }) => hex(i.vid) === seen.usb!.vid && hex(i.pid) === seen.usb!.pid)) why = "its USB ids";
      if (!why && said && Array.isArray(cn.grblBanner)) {
        const w = cn.grblBanner.find((b: unknown) => typeof b === "string" && b.trim() && said.includes(b.trim().toLowerCase()));
        if (w) why = `“${w}” in what it says`;
      }
      if (!why && seen.reports && reportsAs(model, seen.reports)) why = `what it says it is (${seen.reports})`;
      if (!why && net) {
        const starts = [cn.wifi?.discover?.nameStartsWith, cn.ethernet?.discover?.nameStartsWith].filter((x): x is string => typeof x === "string" && !!x.trim());
        const s = starts.find((x) => net.startsWith(x.toLowerCase()));
        if (s) why = `its network name (${seen.netName})`;
      }
      if (why) out.push({ maker: mk.maker, model, why });
    }
  }
  return out;
}

/** The matches as a catalog to pick from (manufacturers in their order, models as listed). */
export function matchCatalog(ms: Match[]): CatalogMaker[] {
  const out: CatalogMaker[] = [];
  for (const m of ms) {
    let mk = out.find((x) => x.maker === m.maker);
    if (!mk) out.push((mk = { maker: m.maker, models: [] }));
    mk.models.push(m.model);
  }
  return out;
}
