import { useEffect, useState, type ReactNode } from "react";
import { useStore } from "../lib/store";
import { displayDigits, fromDisplay, niceStep, defaultSpeedUnit, toDisplay, unitLabel, type SpeedUnit } from "../lib/units";

interface NumProps {
  label: string;
  /** internal unit: "mm" fields follow the inch / mm preference, "mm/s" fields the laser's speed unit */
  unit?: string;
  /** speed unit to show instead of the current laser's (Device Settings shows the laser being edited) */
  speedUnit?: SpeedUnit;
  value: number;
  onChange: (v: number) => void;
  step?: number;
  min?: number;
  max?: number;
  hint?: string;
  digits?: number;
  /** show ▲ / ▼ buttons to step the value (typing still works) */
  spin?: boolean;
}

/** Numeric input that commits on Enter / blur (one undo step per edit). */
/** The speed unit for the current mm / inch preference. */
export function useSpeedUnit(): SpeedUnit {
  const u = useStore((s) => s.units);
  return defaultSpeedUnit(u);
}

export function Num(props: NumProps) {
  const u = useStore((s) => s.units);
  const laserSu = useSpeedUnit();
  const su = props.speedUnit ?? laserSu;
  const converts = props.unit === "mm/s" ? su !== "mm/s" : props.unit === "mm" && u === "in";
  if (!converts) return <NumField {...props} />;
  // the field works in the shown unit (inches, mm/min, in/min …); values go back in mm or mm/s
  const t = (v: number) => toDisplay(v, props.unit, u, su);
  return (
    <NumField
      {...props}
      digits={undefined}
      unit={unitLabel(props.unit, u, su)}
      value={t(props.value)}
      min={props.min != null ? t(props.min) : undefined}
      max={props.max != null ? t(props.max) : undefined}
      step={niceStep(t(props.step ?? 1))}
      precision={displayDigits(props.unit, u, su)}
      onChange={(v) => props.onChange(fromDisplay(v, props.unit, u, su))}
    />
  );
}

function NumField(props: NumProps & { precision?: number }) {
  const p = 10 ** (props.precision ?? 3);
  const fmt = (v: number) => (props.digits != null ? v.toFixed(props.digits) : String(Math.round(v * p) / p));
  const [text, setText] = useState(fmt(props.value));
  useEffect(() => setText(fmt(props.value)), [props.value, props.unit]);
  const commit = () => {
    // untouched text: don't write back a rounded copy of the value
    if (text === fmt(props.value)) return;
    let v = parseFloat(text);
    if (isNaN(v)) return setText(fmt(props.value));
    if (props.min != null) v = Math.max(props.min, v);
    if (props.max != null) v = Math.min(props.max, v);
    if (v !== props.value) props.onChange(v);
    else setText(fmt(v));
  };
  /** step up (+1) or down (-1) from what's typed; Shift steps ten times as far */
  const nudge = (dir: 1 | -1, big: boolean) => {
    let v = (parseFloat(text) || 0) + (props.step ?? 1) * (big ? 10 : 1) * dir;
    if (props.min != null) v = Math.max(props.min, v);
    if (props.max != null) v = Math.min(props.max, v);
    v = Math.round(v * p) / p;
    setText(fmt(v));
    props.onChange(v);
  };
  return (
    <label className="field" title={props.hint}>
      <span className="field-label">{props.label}</span>
      <span className="field-input">
        <input
          type="text"
          inputMode="decimal"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
            if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              nudge(e.key === "ArrowUp" ? 1 : -1, e.shiftKey);
            }
          }}
        />
        {props.unit && <em>{props.unit}</em>}
        {props.spin && (
          <span className="num-spin">
            {([[1, "▲", "Larger"], [-1, "▼", "Smaller"]] as const).map(([dir, glyph, tip]) => (
              <button
                key={dir}
                type="button"
                tabIndex={-1}
                title={tip}
                // keep the caret where it is, and don't let the label focus the field
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => { e.preventDefault(); nudge(dir, e.shiftKey); }}
              >
                {glyph}
              </button>
            ))}
          </span>
        )}
      </span>
    </label>
  );
}

export function Select<T extends string>(props: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void; hint?: string }) {
  return (
    <label className="field" title={props.hint}>
      <span className="field-label">{props.label}</span>
      <select value={props.value} onChange={(e) => props.onChange(e.target.value as T)}>
        {props.options.map(([v, l]) => (
          <option key={v} value={v}>{l}</option>
        ))}
      </select>
    </label>
  );
}

export function Toggle(props: { label: string; value: boolean; onChange: (v: boolean) => void; hint?: string }) {
  return (
    <label className="toggle" title={props.hint}>
      <input type="checkbox" checked={props.value} onChange={(e) => props.onChange(e.target.checked)} />
      <span>{props.label}</span>
    </label>
  );
}

/** A titled block of a pane; with no title (and nothing on the right) it has no header line. */
export function Section(props: { title?: string; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`panel-section ${props.className ?? ""}`}>
      {(props.title || props.right) && (
        <header>
          {props.title && <h3>{props.title}</h3>}
          {props.right}
        </header>
      )}
      {props.children}
    </section>
  );
}

export function Segmented<T extends string>(props: { value: T; options: ([T, string] | [T, string, string])[]; onChange: (v: T) => void }) {
  return (
    <div className="segmented">
      {props.options.map(([v, l, tip]) => (
        <button key={v} className={v === props.value ? "on" : ""} title={tip} onClick={() => props.onChange(v)}>{l}</button>
      ))}
    </div>
  );
}
