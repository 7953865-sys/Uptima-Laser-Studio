// The Virtual Laser runs in a window of its own ("sim"), loading
// the same page in sim mode. Laser events from Rust reach both windows; this
// file passes over what only the main window knows: the laser, the job outline
// and layer speeds. Main side: initSimLink / openSimWindow / clearSim.
// Sim side: joinSimLink / requestPreview.
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { emitTo, listen } from "@tauri-apps/api/event";
import { getState, setState, subscribeStore } from "./store";
import type { Layer, Machine, Output } from "./types";

/** What the virtual laser window needs from the main window. */
interface SimSync {
  machine: Machine | null;
  connected: boolean;
  /** the laser's connection number: this window follows only its events */
  session: number;
  /** the generated job: just the outline the virtual laser draws */
  output: Pick<Output, "preview" | "layerIds"> | null;
  layers: Layer[];
}

/** This window is the virtual laser's (Tauri window "sim"). */
export const isSimWindow = () => {
  try {
    return getCurrentWindow().label === "sim";
  } catch {
    return false; // not in Tauri (plain browser)
  }
};

// ---------------------------------------------------------------- main window

let simReady = false;
let readyWaiters: (() => void)[] = [];

function snapshot(): SimSync {
  const s = getState();
  return {
    machine: s.machine,
    connected: s.connected,
    session: s.session,
    output: s.output ? { preview: s.output.preview, layerIds: s.output.layerIds } : null,
    layers: s.doc.layers,
  };
}

const push = () => { if (simReady) emitTo("sim", "sim-sync", snapshot()).catch(() => {}); };

/** Main window: keep an open virtual laser window up to date. Returns the clean-up. */
export function initSimLink(generate: () => Promise<Output | null>): () => void {
  const unsubs: Promise<() => void>[] = [
    listen("sim-ready", () => {
      simReady = true;
      push();
      readyWaiters.forEach((f) => f());
      readyWaiters = [];
    }),
    listen("sim-gone", () => { simReady = false; }),
    // the virtual laser's Instant preview: generate here, where the design is
    listen("sim-preview", async () => {
      const out = await generate().catch(() => null);
      push();
      emitTo("sim", "sim-preview-done", !!out).catch(() => {});
    }),
  ];
  // only what the virtual laser uses: the laser, connection (and its number), job and layers
  let last = { machine: getState().machine, connected: getState().connected, session: getState().session, output: getState().output, layers: getState().doc.layers };
  const stop = subscribeStore(() => {
    const s = getState();
    if (s.machine === last.machine && s.connected === last.connected && s.session === last.session && s.output === last.output && s.doc.layers === last.layers) return;
    last = { machine: s.machine, connected: s.connected, session: s.session, output: s.output, layers: s.doc.layers };
    push();
  });
  return () => {
    stop();
    unsubs.forEach((p) => p.then((u) => u()));
  };
}

/** Open the virtual laser window (or bring it forward); resolves once it's listening. */
export async function openSimWindow(): Promise<void> {
  const ready = simReady
    ? Promise.resolve()
    : new Promise<void>((res) => {
        readyWaiters.push(res);
        setTimeout(res, 8000); // don't hold a job up forever if the window never says hello
      });
  await invoke("open_sim_window");
  await ready;
}

/** Hide the virtual laser window (the virtual laser was disconnected). */
export const hideSimWindow = () => { invoke("hide_sim_window").catch(() => {}); };

/** "Fresh material" from the menu. */
export const clearSim = () => { emitTo("sim", "sim-clear").catch(() => {}); };

// ---------------------------------------------------------------- virtual laser window

/** Virtual laser window: mirror the main window's laser and job, follow laser events. */
export function joinSimLink(onClear: () => void): () => void {
  const unsubs: Promise<() => void>[] = [
    listen<SimSync>("sim-sync", (e) => {
      const { machine, connected, session, output, layers } = e.payload;
      setState({ machine, connected, session, output: output as Output | null, doc: { ...getState().doc, layers } });
    }),
    listen("sim-clear", () => onClear()),
  ];
  // say hello once listening, so the main window sends what it has
  Promise.all(unsubs).then(() => emitTo("main", "sim-ready").catch(() => {}));
  const bye = () => { emitTo("main", "sim-gone").catch(() => {}); };
  window.addEventListener("beforeunload", bye);
  return () => {
    window.removeEventListener("beforeunload", bye);
    unsubs.forEach((p) => p.then((u) => u()));
  };
}

/** Virtual laser window: have the main window generate the job; resolves with the result. */
export async function requestPreview(): Promise<Output | null> {
  // listening before asking, so a quick answer isn't missed
  let stop: Promise<() => void> = Promise.resolve(() => {});
  const done = new Promise<boolean>((res) => {
    stop = listen<boolean>("sim-preview-done", (e) => res(e.payload));
  });
  await stop;
  await emitTo("main", "sim-preview");
  const ok = await done;
  stop.then((u) => u());
  // the sync carrying the new job arrives just before the "done"
  return ok ? getState().output : null;
}
