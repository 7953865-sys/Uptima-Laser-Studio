// The layer types people pick from, named like xTool Studio's (the user, 2026-12-05): Score, Cut, Engrave,
// Offset Engrave, Image, plus Tool. Underneath, Score and Cut are both line mode (they differ only in power,
// speed and passes; `score` just says which one the setting is for), Engrave is fill mode and Offset Engrave is
// fill mode with offsetFill on. The same names are used on layers and in the material library.
import type { Layer } from "./types";

export type ModeChoice = "score" | "cut" | "fill" | "offset" | "image" | "tool";

export const MODE_CHOICES: [ModeChoice, string, string][] = [
  ["score", "Score", "Mark along the lines without cutting through: fold lines, outlines, detail"],
  ["cut", "Cut", "Cut through the material along the lines"],
  ["fill", "Engrave", "Engrave the inside of closed shapes, scanning back and forth"],
  ["offset", "Offset Engrave", "Engrave the inside of closed shapes by tracing the outline inward ring by ring: crisp edges, fast on galvos"],
  ["image", "Image", "Engrave a picture"],
  ["tool", "Tool", "Shown on the design (guides, jigs, notes) but never burned"],
];

type ModeFields = Pick<Layer, "mode" | "offsetFill"> & { score?: boolean };

export const modeChoice = (l: ModeFields): ModeChoice =>
  l.mode === "line" ? (l.score ? "score" : "cut") : l.mode === "fill" && l.offsetFill ? "offset" : l.mode;

export const modePatch = (c: ModeChoice): Pick<Layer, "mode" | "offsetFill" | "score"> =>
  c === "score" || c === "cut"
    ? { mode: "line", offsetFill: false, score: c === "score" }
    : c === "offset"
      ? { mode: "fill", offsetFill: true, score: false }
      : { mode: c, offsetFill: false, score: false };

/** "Cut", "Offset Engrave"… for a layer or a library entry's settings. */
export const modeLabel = (l: ModeFields) => MODE_CHOICES.find(([c]) => c === modeChoice(l))![1];

/** Words that only name the type, taken out of an old free-text operation. */
const TYPE_WORDS = /\b(cut|cutting|score|scoring|engrave|engraving|fill|line|image|photo|picture|offset|setting|default)\b/gi;

/** An old free-text operation ("Score", "Deep engrave", "color blue") → whether a line setting is a score, and the
 *  short name left once the type words are taken out ("Deep", "Color blue"; "" for plain "Cut"). */
export function fromOperation(op: string | undefined, mode: Layer["mode"]): { score: boolean; name: string } {
  const t = (op ?? "").trim();
  const score = mode === "line" && /\b(score|scoring|kiss|mark|marking|etch)\b/i.test(t);
  const rest = t.replace(TYPE_WORDS, " ").replace(/\s+/g, " ").trim().replace(/^\((.*)\)$/, "$1");
  return { score, name: rest ? rest[0].toUpperCase() + rest.slice(1) : "" };
}
