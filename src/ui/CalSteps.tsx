// The numbered steps every Calibrate Laser… tab is laid out with (the user, 2026-12-08: the same look and feel for
// each test): the next step to do is outlined, done ones are ticked.
import type { ReactNode } from "react";

export type CalStep = { done: boolean; title: string; body?: ReactNode };

export function CalSteps({ steps, children }: { steps: CalStep[]; children?: ReactNode }) {
  const next = steps.findIndex((s) => !s.done);
  return (
    <div className="calibrate-steps">
      <ol>
        {steps.map((s, i) => (
          <li key={i} className={s.done ? "done" : i === next ? "now" : ""}>
            <div className="calibrate-step-title"><span className="calibrate-num">{s.done ? "✓" : i + 1}</span>{s.title}</div>
            {s.body && <div className="calibrate-step-body">{s.body}</div>}
          </li>
        ))}
      </ol>
      {children}
    </div>
  );
}
