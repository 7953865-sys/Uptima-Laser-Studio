// Checks edits to the design that take a while (Weld, Offset, Auto-join, nesting): they keep what was changed
// meanwhile, go to the tab and page they began in, and leave locked and hidden layers alone; and that ids never
// repeat. Tauri's calls are stood in for. Run with `npm run test-edits` (bundled by esbuild, run by node).
let during: () => void = () => {};
let fits = Infinity; // how many parts the stand-in nesting finds room for
const invoke = async (cmd: string, a: any) => {
  await new Promise((r) => setTimeout(r, 5));
  during();
  during = () => {};
  const box = [{ closed: true, pts: [{ x: 0, y: 0 }, { x: 9, y: 0 }, { x: 9, y: 9 }] }];
  if (/offset_items/.test(cmd)) return { items: a.items.map(() => ({ outward: a.options.outward ? box : [], inward: a.options.inward ? box : [] })), hasInner: false };
  if (/boolean|offset/.test(cmd)) return box;
  if (/clean/.test(cmd)) return [box, { pathsBefore: 4, pathsAfter: 1, openBefore: 2, openAfter: 0, duplicatesRemoved: 1, overlapMm: 1 }];
  if (/nest/.test(cmd)) return a.parts.map((_: any, i: number) => (i < fits ? { dx: 100 + i * 20, dy: 0, rotation: 0 } : null));
  return null;
};
Object.assign(globalThis, {
  window: Object.assign(globalThis, {
    __TAURI_INTERNALS__: { invoke, transformCallback: () => 1, metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main", windowLabel: "main" } } },
  }),
});

let failed = 0;
let checks = 0;
function check(ok: unknown, what: string) {
  checks++;
  if (!ok) {
    failed++;
    console.error(`✗ ${what}`);
  }
}

(async () => {
  const S = await import("../src/lib/store");
  const A = await import("../src/lib/actions/arrange");
  const C = await import("../src/lib/actions/shapes");
  const { newLaserTab } = await import("../src/lib/tabs");
  const { getState, setState, commit } = S;
  const sq = (id: string, x: number, layerId = "L1", more = {}): any => ({
    kind: "vector", id, layerId, name: id, ...more,
    paths: [{ closed: true, pts: [{ x, y: 0 }, { x: x + 5, y: 0 }, { x: x + 5, y: 5 }, { x, y: 5 }] }],
  });
  const x = (id: string) => (getState().doc.items.find((i) => i.id === id) as any)?.paths[0].pts[0].x;
  const ids = () => getState().doc.items.map((i) => i.id);
  const layers = [S.makeLayer(0, { id: "L1" }), S.makeLayer(1, { id: "locked", locked: true }), S.makeLayer(2, { id: "hidden", hidden: true })];
  const reset = (items: any[], selection: string[] = []) =>
    setState({ doc: { ...getState().doc, layers, items }, selection, toast: null, machine: { id: "m", bedW: 400, bedH: 400, options: {} } as any });

  // ids
  check(S.newId() !== S.newId(), "ids differ");
  check(parseInt(S.newId().slice(1), 36) > 1.7e12, "ids count on from now, past any saved earlier");
  const own = S.ownIds([sq("a", 0), sq("b", 1), sq("a", 2)]);
  check(own[0].id === "a" && own[1].id === "b" && own[2].id !== "a" && new Set(own.map((i) => i.id)).size === 3, "a repeated id in a file: the second object gets its own");

  // what burns last is on top: the list's order first, then the order made
  const order = (ls: string[]) => S.inBurnOrder({ layers: ls.map((id) => ({ id })), items: [sq("g", 0, "green"), sq("r1", 0, "red"), sq("r2", 0, "red")] } as any).map((i) => i.id).join();
  check(order(["red", "green"]) === "r1,r2,g" && order(["green", "red"]) === "g,r1,r2", "objects lie in the layer list's order");

  // each edit: another object added and one moved meanwhile stay; then one that uses a changed object does nothing
  const edits: [string, () => Promise<unknown>][] = [
    ["Weld", () => A.booleanSelection("union")],
    ["Offset", () => A.offsetSelection({ distance: 1, direction: "out", corners: "round", outerOnly: false, keep: false })],
    ["Auto-join", () => C.cleanUp("join")],
    ["Delete Duplicates", () => C.cleanUp("dedupe")],
    ["Nest", () => C.nestSelection({ ...C.nestSettings(), group: false })],
  ];
  const home = getState().tabId;
  for (const [name, run] of edits) {
    const keeps = name === "Nest";
    reset([sq("a", 0), sq("b", 10), sq("c", 20)], ["a", "b"]);
    during = () => { S.updateItems(["c"], () => sq("c", 77)); commit({ ...getState().doc, items: [...getState().doc.items, sq("new", 50)] }); };
    await run();
    check(x("c") === 77 && ids().includes("new"), `${name}: edits made meanwhile stay`);
    check(keeps ? x("a") === 100 : !ids().includes("b") , `${name}: and it's done`);

    reset([sq("a", 0), sq("b", 10)], ["a", "b"]);
    during = () => S.updateItems(["a"], () => sq("a", 33));
    await run();
    check(x("a") === 33 && x("b") === 10 && ids().length === 2, `${name}: an object changed meanwhile isn't changed back`);
    check(getState().toast?.kind === "error", `${name}: and a message says so`);

    // another tab in front by then
    reset([sq("a", 0), sq("b", 10)], ["a", "b"]);
    let other = "";
    during = () => { other = newLaserTab()!; };
    await run();
    check(getState().tabId === other && getState().doc.items.length === 0, `${name}: nothing goes into another tab`);
    const back = S.tabState(home)!.doc.items as any[];
    check(keeps ? back.find((i) => i.id === "a").paths[0].pts[0].x === 100 : !back.some((i) => i.id === "b"), `${name}: its own tab gets it`);
    S.switchTab(home);

    // another page by then
    reset([sq("a", 0), sq("b", 10)], ["a", "b"]);
    const page = getState().pageId;
    during = () => S.addPage("Page 2", { ...getState().doc, items: [] });
    await run();
    check(getState().pageId !== page && getState().doc.items.length === 0, `${name}: nothing goes onto another page`);
    S.switchPage(page);
  }

  // nothing selected: locked and hidden layers are left alone
  for (const op of ["join", "dedupe"] as const) {
    const l = sq("l", 20, "locked"), h = sq("h", 30, "hidden");
    reset([sq("a", 0), sq("b", 10), l, h]);
    await C.cleanUp(op);
    check(getState().doc.items.includes(l) && getState().doc.items.includes(h) && ids().length === 3, `${op} with nothing selected leaves locked and hidden objects alone`);
  }
  const l = sq("l", 20, "locked", { groupId: "g1" }), h = sq("h", 30, "hidden"), g = sq("g", 40, "L1", { groupId: "g1" });
  reset([sq("a", 0), sq("b", 10), l, h, g]);
  await C.nestSelection({ ...C.nestSettings(), group: false });
  check(x("a") === 100 && x("b") === 130 , "nesting with nothing selected moves the free parts");
  check([l, h, g].every((i) => getState().doc.items.includes(i)), "and leaves locked and hidden ones, and a group with one in it");

  // parts that don't fit go off the work area (400 × 400 with no laser), clear of each other and of what's there
  const { itemBox } = await import("../src/lib/geom");
  const boxOf = (id: string) => itemBox(getState().doc.items.find((i) => i.id === id)!);
  fits = 1;
  const there = sq("there", 450);
  reset([sq("a", 0), sq("b", 10), sq("c", 20), there], ["a", "b", "c"]);
  await C.nestSelection({ ...C.nestSettings(), group: true });
  check(x("a") === 100, "a part that fits is nested");
  const [b1, c1] = [boxOf("b"), boxOf("c")];
  check(b1.minX > itemBox(there).maxX && c1.minX > 400, "parts that don't fit go off the work area, past what's parked there");
  check(b1.maxY < c1.minY || c1.maxY < b1.minY || b1.maxX < c1.minX || c1.maxX < b1.minX, "and not on top of each other");
  check(getState().doc.items.includes(there), "what wasn't nested stays");
  fits = 0;
  reset([sq("a", 0), sq("b", 10)], ["a", "b"]);
  await C.nestSelection({ ...C.nestSettings(), group: true });
  check(x("a") === 0 && x("b") === 10 && getState().toast?.kind === "error", "when nothing fits, nothing moves and a message says so");
  const { parkParts } = await import("../src/lib/parkParts");
  const box = (w: number, h: number) => ({ minX: 5, minY: 5, maxX: 5 + w, maxY: 5 + h });
  const at = (below: boolean) => parkParts([box(30, 60), box(30, 60), box(10, 500)], { w: 200, h: 100 }, [], 2, below).map((d) => [d.dx + 5, d.dy + 5].join());
  check(at(false).join(" ") === "210,0 245,0 280,0", `full columns go on to the right (${at(false).join(" ")})`);
  check(at(true).join(" ") === "0,110 35,110 70,110", `on a rotary, rows below (${at(true).join(" ")})`);

  console.log(failed ? `${failed} of ${checks} edit checks failed.` : `All ${checks} edit checks passed.`);
  process.exit(failed ? 1 : 0);
})();
