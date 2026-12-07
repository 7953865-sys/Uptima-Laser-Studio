// The layer types people pick from, named like xTool Studio's (the user, 2026-12-05): Cut, Score, Fill (was Engrave
// until 2026-12-07, the user; Cut first, the user, same day), Image,
// plus Tool. Underneath, Score and Cut are both line mode (they differ only in power, speed and passes; `score` just
// says which one the setting is for) and Fill is fill mode. The offset pattern (offsetFill: tracing the outline
// inward instead of scanning) is a Fill layer option, not a type: it's how the area is filled, not a material
// setting, so the library neither stores nor applies it. The same names are used on layers and in the library.
import type { Layer } from "./types";
import { t } from "./i18n";

export type ModeChoice = "score" | "cut" | "fill" | "image" | "tool";

export const MODE_CHOICES: [ModeChoice, string, string][] = [
  ["cut", "Cut", "Cut through the material along the lines"],
  ["score", "Score", "Mark along the lines without cutting through: fold lines, outlines, detail"],
  ["fill", "Fill", "Engrave the inside of closed shapes"],
  ["image", "Image", "Engrave a picture"],
  ["tool", "Tool", "Shown on the design (guides, jigs, notes) but never burned"],
];

type ModeFields = Pick<Layer, "mode"> & { score?: boolean };

export const modeChoice = (l: ModeFields): ModeChoice => (l.mode === "line" ? (l.score ? "score" : "cut") : l.mode);

/** The fields a type sets on a layer (the offset pattern stays as it is). */
export const modePatch = (c: ModeChoice): Pick<Layer, "mode" | "score"> =>
  c === "score" || c === "cut" ? { mode: "line", score: c === "score" } : { mode: c, score: false };

/** "Cut", "Fill"… for a layer or a library entry's settings, in English: it's also written into shared laser
 *  files and read back by `fromOperation`. Show `modeName` instead. */
export const modeLabel = (l: ModeFields) => MODE_CHOICES.find(([c]) => c === modeChoice(l))![1];

/** A type's name and what it does, in the interface language (for showing only). */
export const modeText = (c: ModeChoice): string =>
  ({ score: t("Score"), cut: t("Cut||layer type"), fill: t("Fill||layer type"), image: t("Image"), tool: t("Tool") })[c];
export const modeHint = (c: ModeChoice): string =>
  ({
    score: t("Mark along the lines without cutting through: fold lines, outlines, detail"),
    cut: t("Cut through the material along the lines"),
    fill: t("Engrave the inside of closed shapes"),
    image: t("Engrave a picture"),
    tool: t("Shown on the design (guides, jigs, notes) but never burned"),
  })[c];
/** `modeLabel` in the interface language. */
export const modeName = (l: ModeFields) => modeText(modeChoice(l));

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
