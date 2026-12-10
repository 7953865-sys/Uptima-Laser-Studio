// A rotary's chuck and rollers can be geared differently (the user, 2026-12-09), so each has its own steps per
// rotation: `stepsPerRotation` for the rollers, `chuckStepsPerRotation` for the chuck (the rollers' until set).
// Rust: `Rotary::steps`.
import type { Rotary } from "./types";

/** Motor steps for one full turn of the rollers or the chuck, whichever is in use. */
export const rotarySteps = (r: Rotary) => (r.kind === "chuck" ? r.chuckStepsPerRotation ?? r.stepsPerRotation : r.stepsPerRotation);

/** The change that sets the steps per rotation of the type in use. The two stay independent: changing the rollers'
 *  while the chuck has none of its own yet gives the chuck the old shared number first, so it doesn't follow. */
export const rotaryStepsPatch = (r: Rotary, steps: number): Partial<Rotary> =>
  r.kind === "chuck"
    ? { chuckStepsPerRotation: steps }
    : r.chuckStepsPerRotation == null
      ? { stepsPerRotation: steps, chuckStepsPerRotation: r.stepsPerRotation }
      : { stepsPerRotation: steps };
