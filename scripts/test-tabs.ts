// Checks laser tabs' state (src/lib/store.ts, src/lib/tabs.ts): each tab keeps its own design, undo, laser and
// job; a background tab's laser events change only that tab, without anyone redrawing the wrong one; a job being
// got ready holds its tab in front; closing a tab. Run with `npm run test-tabs` (bundled by esbuild, run by node).
import {
  addTab, commit, freshTab, getState, holdTab, inTab, moveTab, setState, subscribeStore, switchTab, tabHeld, tabLocal, tabOfSession, tabState, undo,
} from "../src/lib/store";
import { cantClose, closeLaserTab, newLaserTab, tabLabels } from "../src/lib/tabs";
import type { Item, Machine } from "../src/lib/types";

let failed = 0;
let checks = 0;
function check(ok: unknown, what: string) {
  checks++;
  if (!ok) {
    failed++;
    console.error(`✗ ${what}`);
  }
}

const laser = (id: string, name: string) => ({ id, name, bedW: 400, bedH: 400 }) as unknown as Machine;
const square = (id: string): Item => ({ kind: "vector", id, layerId: getState().doc.layers[0].id, name: id, paths: [] }) as unknown as Item;

// a module's own per-tab state (as the job log keeps its current job)
let mine = "first tab's";
tabLocal({ save: () => mine, load: (v) => { mine = v ?? "fresh"; } });

// tab 1: a laser, a design with one shape, connected as connection 101
const t1 = getState().tabId;
setState({ machine: laser("acmer", "Acmer S1"), connected: true, session: 101 });
commit({ ...getState().doc, items: [square("a")] });
check(getState().dirty && getState().doc.items.length === 1, "tab 1 has its shape");

// tab 2: a new tab, no laser picked, empty, not connected
const t2 = newLaserTab()!;
check(t2 && getState().tabId === t2 && getState().tabs.join() === [t1, t2].join(), "a new tab comes to the front, after the first");
let s = getState();
check(s.doc.items.length === 0 && !s.dirty && !s.connected && s.session === 0 && s.machine === null, "a new tab: empty, no laser picked, not connected");
check(mine === "fresh", "a module's per-tab state starts afresh in a new tab");
undo();
check(getState().doc.items.length === 0, "undo in the new tab doesn't bring back the first tab's design");
setState({ machine: laser("sim", "Virtual Laser"), connected: true, session: 202, connKind: "virtual" });
commit({ ...getState().doc, items: [square("b"), square("c")] });
mine = "second tab's";

// back to tab 1: everything as it was
check(switchTab(t1), "switch back to tab 1");
s = getState();
check(s.doc.items.map((i) => i.id).join() === "a" && s.machine?.id === "acmer" && s.session === 101, "tab 1's design, laser and connection come back");
check(mine === "first tab's", "a module's per-tab state comes back");
undo();
check(getState().doc.items.length === 0, "tab 1's undo is its own");
check(tabState(t2)!.doc.items.length === 2, "tab 2's design waits in the back");

// connections → tabs
check(tabOfSession(101) === t1 && tabOfSession(202) === t2 && tabOfSession(0) === undefined && tabOfSession(999) === undefined, "each connection's tab");

// a background tab's laser event: changes that tab only, and nobody redraws in the middle
let draws = 0;
let wrong = 0;
const stop = subscribeStore(() => {
  draws++;
  if (getState().tabId !== t1 || getState().session !== 101) wrong++;
});
const r = inTab(t2, () => {
  setState({ progress: { running: true, byTime: false, estimateS: 0, sent: 50, acked: 40, total: 100, errors: 0, elapsedS: 3 } as never });
  setState({ toast: { text: "from tab 2", kind: "info" } });
  check(getState().tabId === t2 && getState().session === 202, "inside, tab 2's state is in place");
  check(mine === "second tab's", "inside, tab 2's module state is in place");
  return "done";
});
stop();
check(r === "done", "inTab gives back what it ran");
check(draws === 1 && wrong === 0, `one redraw after, never in the middle (${draws} draws, ${wrong} wrong)`);
check(!getState().progress && tabState(t2)!.progress?.acked === 40, "the progress went to tab 2, not the front tab");
check(getState().toast?.text === "from tab 2", "what it did to the app's state (a toast) stays");
check(mine === "first tab's" && getState().tabId === t1, "the front tab is back as it was");
check(getState().tabsSeq > 0, "the tab bar hears of it");

// labels
const labels = tabLabels();
check(labels.length === 2 && labels[1].running && labels[1].pct === 40 && labels[1].laser === "Virtual Laser" && labels[0].file === "Untitled", "labels say laser, running and %");

// a job being got ready holds the tab
let release!: () => void;
const job = holdTab(() => new Promise<void>((res) => (release = res)));
check(tabHeld() && !switchTab(t2) && getState().tabId === t1, "no switching while a job is got ready");
check(newLaserTab() === null, "no new tab while a job is got ready");
release();
await job;
check(!tabHeld() && switchTab(t2) && getState().tabId === t2, "switching works again once it has gone");

// closing: not a tab with a job running; the last one never
check(cantClose(t2) !== null, "a tab with a job running can't close");
check(!(await closeLaserTab(t2)) && getState().tabs.length === 2, "…and doesn't");
setState({ progress: null, connected: false });
check(await closeLaserTab(t2), "an idle tab closes");
check(getState().tabs.join() === t1 && getState().tabId === t1 && getState().session === 101 && getState().doc.items.length === 0, "its neighbor comes to the front, as it was");
check(!(await closeLaserTab(t1)), "the last tab doesn't close");

// a new tab from a fresh state (freshTab) is independent of the one it came from
const t3 = addTab(freshTab(null, "virtual", ""))!;
check(getState().machine === null && getState().pages.length === 1 && getState().pages[0].id !== tabState(t1)!.pages[0].id, "a fresh tab has its own page");
switchTab(t1);
void t3;

// the camera: each tab its own choice; a new tab starts with its laser's camera
setState({ cameraDevice: "photo", cameraCalibs: { acmer: { source: "usb-cam-1" } as never } });
const t4 = addTab(freshTab(getState().machine, "virtual", ""))!;
check(getState().cameraDevice === "usb-cam-1", "a new tab takes its laser's camera");
setState({ cameraDevice: "xtool-far" });
switchTab(t1);
check(getState().cameraDevice === "photo" && tabState(t4)!.cameraDevice === "xtool-far", "each tab keeps its camera");

// dragging a tab moves it in the bar; nothing else changes
const order = [...getState().tabs];
check(moveTab(t1, order.length - 1) && getState().tabs.join() === [...order.filter((x) => x !== t1), t1].join(), "a dragged tab moves to the end");
check(getState().tabId === t1 && getState().cameraDevice === "photo", "the tab in front stays in front, as it was");
check(!moveTab(t1, 99) && moveTab(t1, 0) && getState().tabs[0] === t1, "past the end stays put; back to the start");

if (failed) {
  console.error(`${failed} tab check(s) failed.`);
  process.exit(1);
}
console.log(`All ${checks} laser tab checks passed.`);
