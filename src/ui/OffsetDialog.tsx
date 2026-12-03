// Offset: a copy of the selected outlines further out or in. The same form sits in the Shape Tools
// toolbar's pop-up and in Tools ▸ Offset Shapes… (⌘⇧O); both remember the last values.
import { useState } from "react";
import { offsetSelection } from "../lib/actions";
import { setState, useStore } from "../lib/store";
import { Num, Toggle } from "./fields";

let last = { dist: 1, inward: false, round: true, keep: true };

/** The offset fields and button; `done` is called after offsetting (to close a pop-up or dialog). */
export function OffsetForm({ done, buttonClass = "btn small primary" }: { done: () => void; buttonClass?: string }) {
  const [v, setV] = useState(last);
  const set = (p: Partial<typeof v>) => setV((o) => (last = { ...o, ...p }));
  return (
    <>
      <Num label="Distance" unit="mm" value={v.dist} min={0.01} step={0.5} onChange={(dist) => set({ dist })} />
      <Toggle label="Inward" value={v.inward} onChange={(inward) => set({ inward })} />
      <Toggle label="Round corners" value={v.round} onChange={(round) => set({ round })} />
      <Toggle label="Keep original" value={v.keep} onChange={(keep) => set({ keep })} />
      <button className={buttonClass} onClick={() => { offsetSelection(v.inward ? -v.dist : v.dist, v.round, v.keep); done(); }}>Offset</button>
    </>
  );
}

/** Tools ▸ Offset Shapes… */
export function OffsetDialog() {
  const open = useStore((s) => s.offsetOpen);
  if (!open) return null;
  const close = () => setState({ offsetOpen: false });
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal offset-dialog">
        <header>
          <h2>Offset Shapes</h2>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="offset-body">
          <OffsetForm done={close} buttonClass="btn primary" />
        </div>
      </div>
    </div>
  );
}
