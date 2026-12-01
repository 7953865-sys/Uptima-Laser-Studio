import { useEffect, useState } from "react";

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
  const bump = (dir: number, big = false) => {
    if (props.disabled) return;
    props.onChange(clamp(props.value + dir * props.step * (big ? 10 : 1)));
  };
  const commit = () => {
    const v = parseFloat(text);
    if (isNaN(v)) return setText(fmt(props.value));
    const c = clamp(v);
    if (c !== props.value) props.onChange(c);
    setText(fmt(c));
  };
  return (
    <div className={`rail-spin ${props.disabled ? "off" : ""}`} title={props.title}>
      <span className="rail-spin-label">{props.label}</span>
      <button tabIndex={-1} disabled={props.disabled} onClick={(e) => bump(1, e.shiftKey)}>▲</button>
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
      <button tabIndex={-1} disabled={props.disabled} onClick={(e) => bump(-1, e.shiftKey)}>▼</button>
      {props.unit && <span className="rail-spin-unit">{props.unit}</span>}
    </div>
  );
}
