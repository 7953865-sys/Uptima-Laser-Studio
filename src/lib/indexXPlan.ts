type TableDirection = 1 | -1;

type TableSetup = {
  availableTravel: number;
  direction: TableDirection;
  settleMs: number;
  returnToStart: boolean;
};

export type IndexXSetup = TableSetup & (
  | { mode: "repeat"; count: number; pitch: number }
  | { mode: "shuttle"; count: number; pitch: number; passes: number }
  | { mode: "split"; length: number; slice: number; overlap: number; field: number }
);

export type IndexXStop = {
  position: number;
  station: number;
  pass: number;
  needsReload: boolean;
  settleMs: number;
  slice?: { from: number; to: number };
};

export type IndexXPlan = {
  count: number;
  stopsPerPass: number;
  travel: number;
  finalPosition: number;
  settleMs: number;
  stopAt: (index: number) => IndexXStop | null;
};

const nonNegative = (value: number) => Number.isFinite(value) && value >= 0;
const positive = (value: number) => Number.isFinite(value) && value > 0;
const wholeCount = (value: number) => Number.isSafeInteger(value) && value >= 1;
const error = (message: string): { error: string } => ({ error: message });

export function planIndexX(setup: IndexXSetup): IndexXPlan | { error: string } {
  if (!nonNegative(setup.availableTravel)) return error("Enter the available travel from the first marking position.");
  if (!nonNegative(setup.settleMs)) return error("Enter a pause of zero milliseconds or longer.");

  let stopsPerPass;
  let pitch;
  if (setup.mode === "split") {
    if (!positive(setup.length) || !positive(setup.slice)) return error("Enter the artwork length and slice size.");
    if (!positive(setup.field) || setup.slice > setup.field) return error("The slice must fit inside the galvo field along the table axis.");
    if (!nonNegative(setup.overlap) || setup.overlap >= setup.slice) return error("Enter an overlap from zero up to, but below, the slice size.");
    pitch = setup.slice - setup.overlap;
    const advances = Math.max(0, (setup.length - setup.slice) / pitch);
    stopsPerPass = 1 + Math.ceil(advances - Number.EPSILON * Math.max(1, advances) * 4);
  } else {
    if (!wholeCount(setup.count)) return error("Enter a whole number of fixture positions.");
    if (setup.count > 1 && !positive(setup.pitch)) return error("Enter the center-to-center fixture pitch.");
    stopsPerPass = setup.count;
    pitch = setup.count === 1 ? 0 : setup.pitch;
  }

  const passes = setup.mode === "shuttle" ? setup.passes : 1;
  if (!wholeCount(passes)) return error("Enter a whole number of shuttle passes.");
  const count = stopsPerPass * passes;
  if (!wholeCount(count)) return error("The plan has too many marking stops.");

  const travel = (stopsPerPass - 1) * pitch;
  const tolerance = Number.EPSILON * Math.max(1, travel, setup.availableTravel) * 4;
  if (!Number.isFinite(travel) || travel - setup.availableTravel > tolerance) {
    return error("The last marking position exceeds the available table travel.");
  }

  const signed = (distance: number) => distance === 0 ? 0 : setup.direction * distance;
  const finalPosition = setup.returnToStart || passes % 2 === 0 ? 0 : signed(travel);

  return {
    count, stopsPerPass, travel, finalPosition,
    settleMs: (count - passes) * setup.settleMs,
    stopAt(index) {
      if (!Number.isSafeInteger(index) || index < 0 || index >= count) return null;
      const pass = Math.floor(index / stopsPerPass);
      const stopInPass = index % stopsPerPass;
      const station = pass % 2 === 0 ? stopInPass : stopsPerPass - 1 - stopInPass;
      const distance = station * pitch;
      return {
        position: signed(distance),
        station: station + 1,
        pass: pass + 1,
        needsReload: pass > 0 && stopInPass === 0,
        settleMs: stopInPass === 0 ? 0 : setup.settleMs,
        ...(setup.mode === "split" ? { slice: { from: distance, to: Math.min(setup.length, distance + setup.slice) } } : {}),
      };
    },
  };
}
