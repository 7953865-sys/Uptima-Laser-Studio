// Checks that a removed laser's calibration comes back when the same model is added again (src/lib/keptLaser.ts,
// machineSettings.ts), and a laser's backup file (laserBackup.ts, actions/backup.ts). Tauri's calls are stood in for. Run with `npm run test-kept`.
let file = "";
const disk: Record<string, string> = {};
const invoke = async (cmd: string, a: any) => {
  if (cmd === "plugin:dialog|save") return "/b.pilaser";
  if (cmd === "write_text_file") disk[a.path] = a.contents;
  if (cmd === "read_text_file") return disk[a.path];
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

  // Laser Settings open while its device is edited
  const was = g("x"), now = g("x", { maxRate: 9, accel: 5, deviceBase: { v: 2 } });
  const merged = K.withSaved({ ...was, accel: 7, name: "typed" }, was, now) as any;
  check(merged.maxRate === 9 && merged.deviceBase.v === 2 && merged.accel === 7 && merged.name === "typed", "the device's new values come in, what was typed stays");

  // ---- backup files
  const B = await import("../src/lib/laserBackup");
  const A = await import("../src/lib/actions/backup");
  const entry = (id: string, more: any = {}): any => ({ id, material: "Slate", thickness: null, name: "", machineId: "", machineName: "", settings: { mode: "fill", speed: 100, power: 20, passes: 1 }, notes: "", tested: true, source: "user", created: "", updated: "", ...more });
  const calib: any = { machineId: "cox", source: "xtool-field", h: [1, 0, 0, 0, 1, 0, 0, 0, 1] };
  const cox = { ...old, id: "cox", name: "My COX", address: "here", offsetX: 0, testPresets: [{ name: "p" }] };
  const lib = [
    entry("mine", { machineId: "cox", favoriteFor: ["cox", "p3"] }),
    entry("model", { maker: cox.maker, model: cox.model }),
    entry("any"),
    entry("p3s", { machineId: "p3" }),
  ];
  const at = (machines: any[], entries: any[], calibs: any) => setState({ machines, machine: machines[0] ?? null, library: { version: 1, entries }, cameraCalibs: calibs, connected: false, toast: null, restoreLaser: null });
  at([cox, g("p3")], lib, { cox: calib });
  await A.backUpLaser(cox);
  const raw = disk["/b.pilaser"];
  const b = B.readBackup(raw);
  check(JSON.stringify(b.machine) === JSON.stringify(cox), "the laser is in the file whole: name, connection, calibration, rotary, presets");
  check(b.camera?.machineId === "cox" && b.materials.map((e) => e.id).join() === "mine,model", "with its camera alignment and its own materials only");
  check(b.materials[0].favoriteFor!.join() === "cox", "stars for other lasers stay out");
  check(B.backupName({ ...cox, name: "A/B: 1" }, "2026-12-13") === "A-B- 1 2026-12-13.pilaser", "a file name every system takes");

  // another computer: nothing there yet
  at([], [], {});
  await A.openLaserBackup("/b.pilaser");
  check(getState().restoreLaser && !getState().machines.length, "opening only asks");
  check(A.restoreLaser(getState().restoreLaser!, false), "restored");
  let s = getState();
  check(s.machine?.id === "cox" && s.machine.name === "My COX" && s.machine.rotary.stepsPerRotation === 4000 && !calStale(s.machine) && s.machine.galvo!.correction, "the laser as it was, its calibration fitting");
  check(s.cameraCalibs.cox && s.library.entries.length === 2 && !s.restoreLaser, "camera alignment and materials too");

  // still on the list: replaced, the library's own newer settings kept
  at([{ ...cox, name: "Renamed", rotary: rot }, g("p3")], [entry("mine", { machineId: "cox", notes: "newer" })], {});
  A.restoreLaser(b, false);
  s = getState();
  check(s.machines.length === 2 && s.machine!.name === "My COX" && s.machine!.rotary.stepsPerRotation === 4000, "replaced in place");
  check(s.library.entries.length === 2 && s.library.entries.find((e) => e.id === "mine")!.notes === "newer", "materials already there are left alone");

  // a copy beside it
  A.restoreLaser(b, true);
  s = getState();
  const c = s.machine!;
  check(s.machines.length === 3 && c.id !== "cox" && c.name === "My COX (restored)" && s.machines.some((x) => x.id === "cox"), "a copy has an id and name of its own");
  check(s.cameraCalibs[c.id]?.machineId === c.id && s.library.entries.filter((e) => e.machineId === c.id).length === 1 && new Set(s.library.entries.map((e) => e.id)).size === s.library.entries.length, "and its own camera alignment and materials");

  // connected: refused
  setState({ machine: s.machines.find((x) => x.id === "cox")!, connected: true });
  check(!A.restoreLaser(b, false) && /Disconnect/.test(getState().toast?.text ?? JSON.stringify(getState().toast)), "not while that laser is connected");

  for (const [bad, why] of [["{oops", "damaged"], ["{}", "isn't a PiLight"], [JSON.stringify({ ...b, pilightLaserBackup: 2 }), "newer"], [JSON.stringify({ ...b, machine: { ...cox, bedW: null } }), "missing"], ["null", "isn't a PiLight"]]) {
    let msg = "";
    try { B.readBackup(bad); } catch (e) { msg = (e as Error).message; }
    check(msg.includes(why), `refused, saying why: ${why} (${msg})`);
  }

  console.log(failed ? `${failed} of ${checks} checks failed` : `${checks} checks passed`);
  process.exit(failed ? 1 : 0);
})();
