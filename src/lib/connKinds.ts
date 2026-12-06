// The ways PiLight can connect to a given laser.
import type { ConnKind } from "./store";
import type { Machine } from "./types";
import { DEFAULT_CONNECT, ownDriver } from "./pidev/drivers";

export function connKindsFor(m: Pick<Machine, "controller" | "family" | "fileOnly" | "virtualLaser"> | null): [ConnKind, string][] {
  // a virtual laser is a laser of its own: it shows its jobs burning in the Virtual Laser window
  if (m?.virtualLaser) return [["virtual", "Virtual Laser"]];
  // lasers that take a G-code file (e.g. Bambu Lab R1: sent from the manufacturer's app or a card)
  if (m?.fileOnly) return [["file", "Save G-code file"]];
  // the laser's driver says (pidev/drivers.ts `connect`)
  return (ownDriver(m)?.connect ?? DEFAULT_CONNECT).kinds as [ConnKind, string][];
}

export type LinkKind = "usb" | "wifi" | "ethernet";
export const LINK_LABEL: Record<LinkKind, string> = { usb: "USB", wifi: "Wi-Fi", ethernet: "Ethernet" };

/** The physical connections (USB, Wi-Fi, Ethernet) this laser has, and the PiLight connection each one uses.
 *  Empty for lasers that don't connect (virtual, file only). */
export function linksFor(m: Pick<Machine, "controller" | "family" | "fileOnly" | "virtualLaser" | "motion"> | null): Partial<Record<LinkKind, ConnKind>> {
  if (m?.virtualLaser || m?.fileOnly) return {};
  const c = ownDriver(m)?.connect ?? DEFAULT_CONNECT;
  return ((m?.motion === "galvo" && c.galvoLinks) || c.links) as Partial<Record<LinkKind, ConnKind>>;
}

/** The laser's physical connection: as chosen, or guessed from its connection type. */
export function linkOf(m: Pick<Machine, "link" | "connKind" | "address">): LinkKind | undefined {
  if (m.link) return m.link;
  if (isUsbAddress(m.address)) return "usb";
  if (m.connKind === "serial") return "usb";
  if (m.connKind === "tcp" || m.connKind === "xtool-wifi" || m.connKind === "xtool-v2") return "wifi";
  return undefined;
}

/** An xTool network model on its USB cable: PiLight finds its address when connecting. */
export const USB_ADDRESS = "usb";
export function isUsbAddress(a?: string): boolean {
  return (a ?? "").trim().toLowerCase() === USB_ADDRESS;
}

/** An IPv4 address (each part 0–255), optionally with :port. */
export function isIp(a: string): boolean {
  const [ip, port, ...rest] = a.trim().split(":");
  if (rest.length || (port !== undefined && !(/^\d{1,5}$/.test(port) && +port > 0 && +port <= 65535))) return false;
  const parts = ip.split(".");
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && +p <= 255);
}
