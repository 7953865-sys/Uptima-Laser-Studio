// The ways PiLight can connect to a given laser.
import type { ConnKind } from "./store";
import type { Machine } from "./types";

export function connKindsFor(m: Pick<Machine, "controller" | "family" | "fileOnly" | "virtualLaser"> | null): [ConnKind, string][] {
  // a virtual laser is a laser of its own: it shows its jobs burning in the Virtual Laser window
  if (m?.virtualLaser) return [["virtual", "Virtual Laser"]];
  // lasers that take a G-code file (e.g. Bambu Lab R1: sent from the manufacturer's app or a card)
  if (m?.fileOnly) return [["file", "Save G-code file"]];
  const xt = m?.controller === "xtool" ? m.family : "";
  if (xt === "xtool-d") return [["serial", "USB"], ["xtool-wifi", "Wi-Fi"]];
  if (xt === "xtool-s1") return [["serial", "USB"]];
  if (xt === "xtool-v2") return [["xtool-v2", "Wi-Fi"]];
  // galvo cards on raw USB: PiLight finds the card itself, no port to pick (as LightBurn)
  if (m?.controller === "bsl" || m?.controller === "bjjcz") return [["usb-galvo", "USB"]];
  return [["serial", "USB / Serial"], ["tcp", "Network"]];
}

export type LinkKind = "usb" | "wifi" | "ethernet";
export const LINK_LABEL: Record<LinkKind, string> = { usb: "USB", wifi: "Wi-Fi", ethernet: "Ethernet" };

/** The physical connections (USB, Wi-Fi, Ethernet) this laser has, and the PiLight connection each one uses.
 *  Empty for lasers that don't connect (virtual, file only). */
export function linksFor(m: Pick<Machine, "controller" | "family" | "fileOnly" | "virtualLaser" | "motion"> | null): Partial<Record<LinkKind, ConnKind>> {
  if (m?.virtualLaser || m?.fileOnly) return {};
  const xt = m?.controller === "xtool" ? m.family : "";
  if (xt === "xtool-d") return { usb: "serial", wifi: "xtool-wifi" };
  if (xt === "xtool-s1") return { usb: "serial" };
  // xTool's galvo lasers (F2 Ultra …) on USB show up as a network adapter; PiLight finds them (address "usb")
  if (xt === "xtool-v2") return m?.motion === "galvo" ? { usb: "xtool-v2", wifi: "xtool-v2", ethernet: "xtool-v2" } : { wifi: "xtool-v2", ethernet: "xtool-v2" };
  if (m?.controller === "bsl" || m?.controller === "bjjcz") return { usb: "usb-galvo" };
  return { usb: "serial", wifi: "tcp", ethernet: "tcp" };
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
