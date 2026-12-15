// Help ▸ Getting Started.
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import { getState, setState, useStore } from "../lib/store";
import { api } from "../lib/api";
import { importDialog, simulateLaser, setUnits } from "../lib/actions";
import { openMachineSettings, openNewMachine } from "./MachineDialog";
import { getPrefs, usePrefs } from "../lib/prefs";

const onMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
import { fmtSizeU } from "../lib/units";

const mac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
const SEEN_KEY = "pilight.seenWelcome";
export function shouldWelcome(): boolean {
  try {
    return !localStorage.getItem(SEEN_KEY) || getPrefs().welcomeEveryLaunch;
  } catch {
    return false;
  }
}
function markSeen() {
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    /* fine */
  }
}

export function GettingStarted() {
  const open = useStore((s) => s.helpOpen === "start");
  const machine = useStore((s) => s.machine);
  const units = useStore((s) => s.units);
  const connected = useStore((s) => s.connected);
  if (!open) return null;
  const close = () => {
    markSeen();
    setState({ helpOpen: null });
  };
  const step = (n: number, title: string, body: React.ReactNode, done = false) => (
    <div className={`gs-step ${done ? "done" : ""}`}>
      <span className="gs-num">{done ? "✓" : n}</span>
      <div>
        <b>{title}</b>
        <div className="gs-text">{body}</div>
      </div>
    </div>
  );
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal gs-dialog">
        <header>
          <h2>Welcome to PiLight</h2>
          <span className="muted-text">Five steps to a first burn</span>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="gs-body">
          {step(1, "Your machine", (
            <>
              {machine ? <>Using <b>{machine.name}</b> ({fmtSizeU(machine.bedW, machine.bedH, units)}). </> : null}
              Pick it in the Laser panel, or set up your own.
              <div className="row">
                <button className="btn small" onClick={() => { close(); openMachineSettings(); }}>Check its settings…</button>
                <button className="btn small" onClick={() => { close(); openNewMachine(); }}>Add my laser…</button>
              </div>
            </>
          ), !!machine)}
          {step(2, "Millimeters or inches", (
            <div className="row">
              <button className={`btn small ${units === "mm" ? "primary" : ""}`} onClick={() => setUnits("mm")}>Millimeters</button>
              <button className={`btn small ${units === "in" ? "primary" : ""}`} onClick={() => setUnits("in")}>Inches</button>
              <span className="muted-text">Change any time: {onMac ? "PiLight" : "File"} ▸ Preferences…</span>
            </div>
          ))}
          {step(3, "Connect", (
            <>
              Add your laser (the + button in the Laser panel) and press Connect. No laser yet, or not at hand? <b>Simulate</b> shows its jobs burning in the Virtual Laser window, a safe way to try everything first.
              <div className="row">
                <button className="btn small" disabled={connected || !machine} onClick={simulateLaser}>Simulate my laser</button>
              </div>
            </>
          ), connected)}
          {step(4, "A first design", (
            <>
              Draw with the tools on the left, add text (T), or import SVG, DXF, PDF or a photo.
              <div className="row">
                <button className="btn small" onClick={() => { close(); importDialog(); }}>Import artwork…</button>
                <button className="btn small" onClick={() => { close(); setState({ artLibraryOpen: true }); }}>Open my art library…</button>
              </div>
            </>
          ), getState().doc.items.length > 0)}
          {step(5, "Dial in your material", (
            <>
              Burn a labeled test grid, then save the best square's settings to the material library.
              <div className="row">
                <button className="btn small" onClick={() => { close(); setState({ materialTestOpen: true }); }}>Make a material test…</button>
              </div>
            </>
          ))}
          <div className="muted-text">Then <b>Frame</b> to check placement and <b>Start</b>. Tools ▸ Keyboard Shortcuts… lists every key.</div>
        </div>
        <footer>
          <span className="spacer" />
          <button className="btn primary" onClick={close}>Let's go</button>
        </footer>
      </div>
    </div>
  );
}
