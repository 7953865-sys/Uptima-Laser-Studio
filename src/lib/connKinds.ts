// The ways PiLight can connect to a given laser.
import type { ConnKind } from "./store";
import type { Machine } from "./types";

export function connKindsFor(m: Pick<Machine, "controller" | "family" | "fileOnly"> | null): [ConnKind, string][] {
  // lasers that take a G-code file (e.g. Bambu Lab R1: sent from the maker's app or a card)
  if (m?.fileOnly) return [["file", "Save G-code file"], ["virtual", "Virtual laser"]];
  const xt = m?.controller === "xtool" ? m.family : "";
  if (xt === "xtool-d") return [["serial", "USB"], ["xtool-wifi", "Wi-Fi"], ["virtual", "Virtual"]];
  if (xt === "xtool-s1") return [["serial", "USB"], ["virtual", "Virtual"]];
  if (xt === "xtool-v2") return [["xtool-v2", "Network"], ["virtual", "Virtual laser"]];
  return [["serial", "USB / Serial"], ["tcp", "Network"], ["virtual", "Virtual laser"]];
}
