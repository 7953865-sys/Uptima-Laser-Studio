// The ways PiLight can connect to a given laser.
import type { ConnKind } from "./store";
import type { Machine } from "./types";

export function connKindsFor(m: Pick<Machine, "controller" | "family" | "fileOnly" | "simulator"> | null): [ConnKind, string][] {
  // a virtual laser is a laser of its own: it runs jobs in the 3D Simulator
  if (m?.simulator) return [["virtual", "3D Simulator"]];
  // lasers that take a G-code file (e.g. Bambu Lab R1: sent from the maker's app or a card)
  if (m?.fileOnly) return [["file", "Save G-code file"]];
  const xt = m?.controller === "xtool" ? m.family : "";
  if (xt === "xtool-d") return [["serial", "USB"], ["xtool-wifi", "Wi-Fi"]];
  if (xt === "xtool-s1") return [["serial", "USB"]];
  if (xt === "xtool-v2") return [["xtool-v2", "Wi-Fi"]];
  return [["serial", "USB / Serial"], ["tcp", "Network"]];
}
