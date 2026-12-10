import { useEffect, useRef, useState } from "react";
import { holdHistory } from "../lib/store";

/** Compact vertical spinner for the tool rail: label, value, ▲ / ▼. */
export function RailSpinner(props: {
  label: string;
  title: string;
  value: number;
  step: number;
  min: number;
  max: number;
  unit?: string;
  disabled?: boolean;
  integer?: boolean;
  onChange: (v: number) => void;
}) {
  const fmt = (v: number) => (props.integer ? String(Math.round(v)) : String(Math.round(v * 100) / 100));
  const [text, setText] = useState(fmt(props.value));
  useEffect(() => setText(fmt(props.value)), [props.value]);
  const clamp = (v: number) => {
    const c = Math.min(props.max, Math.max(props.min, v));
    return props.integer ? Math.round(c) : Math.round(c * 1000) / 1000;
  };
  // the latest value, so a held button keeps counting from where it got to (props lag a render behind)
  const cur = useRef(props.value);
  useEffect(() => { cur.current = props.value; }, [props.value]);
  const bump = (dir: number, big = false) => {
    if (props.disabled) return;
    const v = clamp(cur.current + dir * props.step * (big ? 10 : 1));
    cur.current = v;
    setText(fmt(v));
    props.onChange(v);
  };
  // a ▲ / ▼ held down repeats like the other spinners (the user, 2026-12-10): after 0.4 s, 12 steps a second, 30
  // after 2 s; the whole hold is one undo step
  const hold = useRef<{ stop: () => void } | null>(null);
  const stopHold = () => hold.current?.stop();
  useEffect(() => stopHold, []);
  const startHold = (dir: 1 | -1, big: boolean) => {
    stopHold();
    if (props.disabled) return;
    const release = holdHistory();
    const began = Date.now();
    bump(dir, big);
    const tick = () => {
      bump(dir, big);
      h.timer = window.setTimeout(tick, Date.now() - began > 2000 ? 33 : 80);
    };
    const h = {
      timer: window.setTimeout(tick, 400),
      stop: () => {
        window.clearTimeout(h.timer);
        window.removeEventListener("pointerup", h.stop);
        window.removeEventListener("blur", h.stop);
        hold.current = null;
        release();
      },
    };
    window.addEventListener("pointerup", h.stop);
    window.addEventListener("blur", h.stop);
    hold.current = h;
  };
  const holdProps = (dir: 1 | -1) => ({
    onMouseDown: (e: React.MouseEvent) => e.preventDefault(),
    onPointerDown: (e: React.PointerEvent) => { if (e.button !== 0) return; e.preventDefault(); startHold(dir, e.shiftKey); },
    onPointerLeave: stopHold,
    onPointerCancel: stopHold,
  });
  const commit = () => {
    const v = parseFloat(text);
    if (isNaN(v)) return setText(fmt(props.value));
    const c = clamp(v);
    if (c !== props.value) props.onChange(c);
    setText(fmt(c));
  };
  return (
    <div className={`rail-spin ${props.disabled ? "off" : ""}`} title={props.title}>
      {/* longer labels (Scallops, Windungen) shrink to fit the 44 px rail */}
      <span className="rail-spin-label" style={props.label.length > 6 ? { fontSize: 8, letterSpacing: 0 } : undefined}>{props.label}</span>
      <button tabIndex={-1} disabled={props.disabled} {...holdProps(1)}>▲</button>
      <input
        value={text}
        disabled={props.disabled}
        inputMode="decimal"
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onWheel={(e) => bump(e.deltaY < 0 ? 1 : -1, e.shiftKey)}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          if (e.key === "ArrowUp") { e.preventDefault(); bump(1, e.shiftKey); }
          if (e.key === "ArrowDown") { e.preventDefault(); bump(-1, e.shiftKey); }
        }}
      />
      <button tabIndex={-1} disabled={props.disabled} {...holdProps(-1)}>▼</button>
      {props.unit && <span className="rail-spin-unit">{props.unit}</span>}
    </div>
  );
}
