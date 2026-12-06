// Galvo setup checklist (Laser Settings ▸ Advanced ▸ Setup checklist…): the galvo tools in the order to use them on
// a new laser (field calibration, red dot, laser timing), each with what to look for, a button that opens it, a tick
// and a note. Ticks and notes are kept per laser in galvo-checks.json in the app data folder (not in the laser's
// settings: they're the user's own record, and sharing a laser doesn't carry them).
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { invoke } from "@tauri-apps/api/core";
import type { Machine } from "../lib/types";

export type CheckId = "field" | "redDot" | "timing";
interface Check { done: boolean; note: string; date?: string }
type Saved = Record<string, Partial<Record<CheckId, Check>>>;

let saved: Saved | null = null;
async function load(): Promise<Saved> {
  if (saved) return saved;
  try {
    const raw = await invoke<string>("appdata_load", { name: "galvo-checks.json" });
    saved = raw.trim() ? JSON.parse(raw) : {};
  } catch {
    saved = {};
  }
  return saved!;
}
const persist = () => invoke("appdata_save", { name: "galvo-checks.json", json: JSON.stringify(saved, null, 2) }).catch(() => {});

interface Step { id: CheckId; title: string; how: string; look: string; button: string }

export function checklistSteps(m: Machine): Step[] {
  const s: Step[] = [
    {
      id: "field", title: "Field calibration", button: "Calibrate…",
      how: "Print the sheet at 100 % (not “fit to page”), burn the dots on it, measure and add a photo, a scan or ruler lengths.",
      look: "The dots land near the circles; after saving, a square burned at the edge of the field measures right.",
    },
    {
      id: "redDot", title: "Red dot", button: "Align…",
      how: "Burn the target, press Frame and nudge the red square onto the burned one.",
      look: "↑ moves the red frame up and → moves it right; the frame starts again after each nudge; Stop Frame stops it.",
    },
  ];
  if (m.controller === "bjjcz" || m.controller === "bsl")
    s.push({
      id: "timing", title: "Laser timing", button: "Test…",
      how: "Burn the grid of squares, then click the cleanest square in each row and press Use These.",
      look: "The short line marks the top-left square; the squares in a row look different from each other.",
    });
  return s;
}

export function GalvoChecklist({ m, open, onClose }: { m: Machine; open: (id: CheckId) => void; onClose: () => void }) {
  const [mine, setMine] = useState<Partial<Record<CheckId, Check>>>({});
  useEffect(() => { load().then((s) => setMine(s[m.id] ?? {})); }, [m.id]);
  const steps = checklistSteps(m);
  const put = (id: CheckId, p: Partial<Check>) => {
    const next = { ...mine, [id]: { done: false, note: "", ...mine[id], ...p } };
    if (p.done) next[id]!.date = new Date().toISOString().slice(0, 10);
    setMine(next);
    saved = { ...(saved ?? {}), [m.id]: next };
    persist();
  };
  const left = steps.filter((s) => !mine[s.id]?.done).length;

  return createPortal(
    <div className="modal-back" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <div className="modal galvo-checks">
        <header>
          <h2>Set Up {m.name}</h2>
          <button className="icon-btn" onClick={onClose}>✕</button>
        </header>
        <div className="galvo-cal-text red-dot-body">
          <p>
            Do these once, in this order, with scrap under the lens and the laser focused. Tick each when it's done; a note
            says what you saw. {left ? `${left} to go.` : "All done."}
          </p>
          <ul className="galvo-checks-list">
            {steps.map((s, i) => {
              const c = mine[s.id];
              return (
                <li key={s.id} className={c?.done ? "done" : ""}>
                  <div className="row">
                    <label className="toggle" style={{ flex: 1 }}>
                      <input type="checkbox" checked={!!c?.done} onChange={(e) => put(s.id, { done: e.target.checked })} />
                      <b>{i + 1}. {s.title}</b>
                      {c?.done && c.date && <span className="muted-text"> · {c.date}</span>}
                    </label>
                    <button className="btn small" onClick={() => open(s.id)}>{s.button}</button>
                  </div>
                  <div className="muted-text">{s.how}</div>
                  <div className="muted-text">Look for: {s.look}</div>
                  <input
                    className="galvo-checks-note"
                    placeholder="Note (what you saw)"
                    defaultValue={c?.note ?? ""}
                    key={`${m.id}-${s.id}-${c ? 1 : 0}`}
                    onBlur={(e) => e.target.value !== (c?.note ?? "") && put(s.id, { note: e.target.value })}
                  />
                </li>
              );
            })}
          </ul>
          <p className="muted-text">The red dot and timing values go into the Laser Settings: Save them to keep them.</p>
        </div>
        <footer>
          <span style={{ flex: 1 }} />
          <button className="btn primary" onClick={onClose}>Done</button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
