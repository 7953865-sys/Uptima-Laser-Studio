// Checks that a removed laser's calibration comes back when the same model is added again (src/lib/keptLaser.ts,
// machineSettings.ts). Tauri's calls are stood in for. Run with `npm run test-kept`.
let file = "";
const invoke = async (cmd: string, a: any) => {
  if (cmd === "appdata_load") return a.name === "machines.json" ? file : "";
  if (cmd === "appdata_save" && a.name === "machines.json") file = a.json;
  return null;
};
Object.assign(globalThis, {
  window: Object.assign(globalThis, {
    __TAURI_INTERNALS__: { invoke, transformCallback: () => 1, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } } },
  }),
});
let failed = 0, checks = 0;
const check = (ok: unknown, what: string) => { checks++; if (!ok) { failed++; console.error(`✗ ${what}`); } };

(async () => {
  const { getState, setState } = await import("../src/lib/store");
  const M = await import("../src/lib/machineSettings");
  const K = await import("../src/lib/keptLaser");
  const { calBasis, calStale } = await import("../src/lib/galvoCal");
  const ax = { reverse: false, scale: 1, bulge: 1, skew: 1, trapezoid: 1 };
  const rot = { enabled: false, kind: "roller", axis: "y", objectDiameter: 50, rollerDiameter: 20, stepsPerRotation: 3200, yStepsPerMm: 80, reverse: false };
  const base = (id: string, more: any = {}): any => ({
    id, name: "COX", kind: "co2", motion: "galvo", controller: "bsl", family: "", maker: "ComMarker", model: "COX (lens A)", bedW: 140, bedH: 140, watts: 40,
    options: {}, rotary: rot, startFrom: { headX: 0, headY: 0 }, connKind: "usb-galvo", address: "",
    galvo: { offsetX: 0, offsetY: 0, angle: 0, galvo2IsX: true, galvo1: ax, galvo2: ax, redDotOffsetX: 0, polygonDelay: 80, correction: null },
    ...more,
  });
  const none = { camera: false, materials: 0 };

  // the COX as calibrated: its own work area, lens calibration, rollers' steps; the rotary left on
  const old = base("old", { bedW: 141, rotary: { ...rot, enabled: true, stepsPerRotation: 4000 }, macros: [{ name: "x" }], jobDone: true, address: "before" });
  old.galvo = { ...old.galvo, polygonDelay: 130, correction: { on: true, basis: calBasis(old) } };
  const fresh = base("new", { name: "Mine", address: "now" });
  const what = K.whatComesBack(old, fresh, { camera: true, materials: 1 });
  check(what.join() === "lens calibration,laser timing,camera alignment,rotary settings,macros,1 material setting", `what comes back: ${what}`);
  const m = K.giveBack(fresh, old);
  check(m.id === "old" && m.name === "Mine" && m.address === "now", "old id, new name and connection");
  check(m.galvo!.correction && !calStale(m) && m.bedW === 141, "the lens calibration still fits the laser");
  check(m.rotary.stepsPerRotation === 4000 && !m.rotary.enabled, "rotary steps back, rotary off");
  check(K.whatComesBack(base("old"), fresh, none).length === 0, "nothing of its own: nothing offered");
  check(K.whatComesBack(base("old", { rotary: { ...rot, enabled: true } }), fresh, none).length === 0, "a rotary only left on isn't worth offering");

  // a gantry: position and scale, its own (just read) work area kept
  const g = (id: string, more: any = {}) => base(id, { motion: "gantry", controller: "grbl", galvo: undefined, maker: "xTool", model: "P3", bedW: 915, ...more });
  const gm = K.giveBack(g("n", { bedW: 900 }), g("o", { offsetX: -1.95, scaleYPct: 0.4 }));
  check(gm.offsetX === -1.95 && gm.scaleYPct === 0.4 && gm.bedW === 900 && !gm.galvo, "gantry: offset and scale back, work area as set up");
  check(K.whatComesBack(g("o", { offsetX: 0 }), g("n"), none).length === 0, "an offset of 0 is no offset");

  // which removed laser
  const r = (x: any, at: string) => ({ machine: x, at });
  const list = [r(base("a"), "2026-01-01"), r(base("b"), "2026-02-01"), r(base("c", { model: "COX (lens B)" }), "2026-03-01"), r(g("d"), "2026-04-01")];
  check(K.removedLike(list, fresh)?.machine.id === "b", "the newest of the same maker and model, not another lens");
  check(!K.removedLike(list, base("x", { model: "Omni 1" })), "another model: none");
  check(K.withRemoved(list, base("a"), "2026-05-01").map((x) => x.machine.id).join() === "a,b,c,d", "removed twice: there once");
  check(K.withRemoved(Array.from({ length: 30 }, (_, i) => r(base(`n${i}`), "2026")), base("z"), "2027").length === K.KEEP_REMOVED, "only so many kept");

  // through the list itself: remove, restart, add again
  setState({ machines: [old, g("p3")], machine: old });
  M.rememberMachine(old);
  M.deleteMachine("old");
  check(getState().machine?.id === "p3" && !JSON.parse(file).mine.includes("old"), "off the list");
  await M.loadMachineSettings();
  const back = M.removedLaserLike(fresh);
  check(back?.machine.galvo?.correction && back.machine.bedW === 141, "still kept after a restart");
  const again = { ...K.giveBack(fresh, back!.machine), name: "Mine" };
  setState({ machines: [...getState().machines, again] });
  M.rememberMachine(again);
  M.forgetRemoved(again.id);
  const f = JSON.parse(file);
  check(!M.removedLaserLike(fresh) && f.removed.length === 0 && f.mine.includes("old") && f.custom.some((c: any) => c.id === "old" && c.galvo.correction), "back on the list with its calibration, no longer kept aside");

  console.log(failed ? `${failed} of ${checks} checks failed` : `${checks} checks passed`);
  process.exit(failed ? 1 : 0);
})();
