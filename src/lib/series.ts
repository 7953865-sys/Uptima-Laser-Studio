// Production runs: repeat the job N times. Between runs either wait for the
// user (swap the blank, then "Start next") or start again after a delay.
// A stop or controller errors end the series. Pure state machine — the app
// feeds it events and does what it says — so it can be tested in node.

export interface SeriesSettings {
  /** total runs, 1 = just this once */
  count: number;
  /** wait for "Start next" between runs (otherwise start after `delayS`) */
  waitForUser: boolean;
  delayS: number;
}

export type SeriesState =
  | { kind: "idle" }
  | { kind: "running"; run: number; total: number }
  | { kind: "waiting"; next: number; total: number }
  | { kind: "countdown"; next: number; total: number; at: number };

export type RunEnd = "finished" | "stopped" | "errors";

/** What to do next after a run ends. */
export function afterRun(s: SeriesState, end: RunEnd, cfg: SeriesSettings, now: number): SeriesState {
  if (s.kind !== "running") return s;
  if (end !== "finished" || s.run >= s.total) return { kind: "idle" };
  return cfg.waitForUser ? { kind: "waiting", next: s.run + 1, total: s.total } : { kind: "countdown", next: s.run + 1, total: s.total, at: now + cfg.delayS * 1000 };
}

/** A run is starting: the first of a new series, or the next of this one. */
export function onStart(s: SeriesState, cfg: SeriesSettings): SeriesState {
  if (s.kind === "waiting" || s.kind === "countdown") return { kind: "running", run: s.next, total: s.total };
  const total = Math.max(1, Math.round(cfg.count));
  return total > 1 ? { kind: "running", run: 1, total } : { kind: "idle" };
}

export function describe(s: SeriesState, now: number): string {
  switch (s.kind) {
    case "idle":
      return "";
    case "running":
      return `Run ${s.run} of ${s.total}`;
    case "waiting":
      return `Ready for run ${s.next} of ${s.total} — load the next piece`;
    case "countdown":
      return `Run ${s.next} of ${s.total} starts in ${Math.max(0, Math.ceil((s.at - now) / 1000))} s`;
  }
}
