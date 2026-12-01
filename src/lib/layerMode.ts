// The layer modes people pick from. "Offset Fill" is a fill traced inward
// ring by ring; underneath it is fill mode with offsetFill switched on.
import type { Layer, LayerMode } from "./types";

export type ModeChoice = LayerMode | "offset";

export const MODE_CHOICES: [ModeChoice, string, string][] = [
  ["line", "Line", "Cut or score along the lines"],
  ["fill", "Fill", "Engrave the inside of closed shapes, scanning back and forth"],
  ["offset", "Offset Fill", "Engrave the inside of closed shapes by tracing the outline inward ring by ring: crisp edges, fast on galvos"],
  ["image", "Image", "Engrave a picture"],
  ["tool", "Tool", "Shown on the design (guides, jigs, notes) but never burned"],
];

export const modeChoice = (l: Pick<Layer, "mode" | "offsetFill">): ModeChoice => (l.mode === "fill" && l.offsetFill ? "offset" : l.mode);

export const modePatch = (c: ModeChoice): Pick<Layer, "mode" | "offsetFill"> =>
  c === "offset" ? { mode: "fill", offsetFill: true } : { mode: c, offsetFill: false };
