// Red dot alignment (Laser Settings ▸ Advanced ▸ Red dot ▸ Align…): burn a square with a cross in the middle, frame the
// same square with the red pointer, and nudge the pointer's offset and scale until it sits on the burn. The values go
// into the Laser Settings being edited (kept with Save, like the fields beside the button). Framing restarts after
// each nudge: Stop, wait for Idle, Frame again (the paths used on the B4), since a frame loops until stopped.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "../lib/api";
import { stopLaser } from "../lib/actions";
import { getState, makeLayer, useStore } from "../lib/store";
import type { Doc, GalvoSettings, Machine, Path } from "../lib/types";
import { Num } from "./fields";

let lastBurn = { power: 20, speed: 500 };

type RedDot = Pick<GalvoSettings, "redDotOffsetX" | "redDotOffsetY" | "redDotScaleX" | "redDotScaleY">;

/** The target: a square half the field wide in the middle, and a small cross at its center (design mm). */
function target(m: Machine): { burn: Path[]; frame: [number, number][] } {
  const cx = m.bedW / 2, cy = m.bedH / 2;
  const h = Math.min(m.bedW, m.bedH) / 4;
  const arm = Math.max(2, h / 6);
  const sq: [number, number][] = [[cx - h, cy - h], [cx + h, cy - h], [cx + h, cy + h], [cx - h, cy + h], [cx - h, cy - h]];
  const pts = (p: [number, number][]) => p.map(([x, y]) => ({ x, y }));
  return {
    burn: [
      { pts: pts(sq.slice(0, 4)), closed: true },
      { pts: pts([[cx - arm, cy], [cx + arm, cy]]), closed: false },
      { pts: pts([[cx, cy - arm], [cx, cy + arm]]), closed: false },
    ],
    frame: sq,
  };
}

const waitIdle = async () => {
  for (let i = 0; i < 30 && getState().status?.state === "Run"; i++) await new Promise((r) => setTimeout(r, 100));
};

export function RedDotAlign({ m, set, onClose }: { m: Machine; set: (p: Partial<RedDot>) => void; onClose: () => void }) {
  const g = m.galvo!;
  const [v, setV] = useState(lastBurn);
  const setBurn = (p: Partial<typeof v>) => setV((o) => (lastBurn = { ...o, ...p }));
  const connected = useStore((s) => s.connected);
  const id = useStore((s) => s.machine?.id);
  const running = useStore((s) => !!s.progress?.running);
  const ready = connected && id === m.id;
  const [framing, setFraming] = useState(false);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const t = target(m);
  const act = async (what: string, f: () => Promise<void>) => {
    setErr("");
    setBusy(what);
    try {
      await f();
    } catch (e) {
      setErr(String(e));
    } finally {
      setBusy("");
    }
  };
  const burn = () =>
    act("burn", async () => {
      const layer = makeLayer(0, { name: "Red dot target", powerMax: v.power, speed: v.speed, airAssist: false });
      const doc: Doc = { layers: [layer], items: [{ kind: "vector", id: "red-dot-target", layerId: layer.id, name: "Red dot target", paths: t.burn }] };
      await api.sendXtoolV2Job(getState().session, doc, m, 0);
    });
  const frame = () =>
    framing
      ? act("stop", async () => { await stopLaser(); setFraming(false); })
      : act("frame", async () => { await api.frameXtoolV2(getState().session, t.frame, m, 0); setFraming(true); });

  // a nudge while framing: frame again with the new values (after a pause, so a run of clicks restarts it once)
  const latest = useRef(m);
  latest.current = m;
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (!framing) return;
    const timer = setTimeout(() => act("frame", async () => {
      await stopLaser();
      await waitIdle();
      await api.frameXtoolV2(getState().session, target(latest.current).frame, latest.current, 0);
    }), 400);
    return () => clearTimeout(timer);
  }, [g.redDotOffsetX, g.redDotOffsetY, g.redDotScaleX, g.redDotScaleY]);
  // closing stops the frame
  const framingRef = useRef(framing);
  framingRef.current = framing;
  useEffect(() => () => { if (framingRef.current) stopLaser(); }, []);

  const r = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;
  const move = (dx: number, dy: number, big: boolean) => {
    const k = big ? 10 : 1;
    set({ redDotOffsetX: r(g.redDotOffsetX + dx * k, 2), redDotOffsetY: r(g.redDotOffsetY + dy * k, 2) });
  };
  const size = (dx: number, dy: number, big: boolean) => {
    const k = big ? 10 : 1;
    set({ redDotScaleX: r((g.redDotScaleX || 1) + dx * k, 4), redDotScaleY: r((g.redDotScaleY || 1) + dy * k, 4) });
  };
  const nb = (label: string, tip: string, f: (big: boolean) => void) => (
    <button className="btn small" title={`${tip} (Shift: ten times as far)`} onClick={(e) => f(e.shiftKey)}>{label}</button>
  );

  return createPortal(
    <div className="modal-back" onKeyDown={(e) => e.key === "Escape" && onClose()}>
      <div className="modal red-dot-align">
        <header>
          <h2>Align the Red Dot</h2>
          <button className="icon-btn" onClick={onClose}>✕</button>
        </header>
        <div className="galvo-cal-text red-dot-body">
          <p>The red pointer takes a slightly different path than the beam, so its frame can sit off the burn. Line it up once:</p>
          <ol>
            <li>Put a piece of scrap (card, wood or anodized metal) under the lens and focus.</li>
            <li>Press Burn: PiLight burns a square half the field wide, with a cross in the middle.</li>
            <li>
              Press Frame, and without moving the scrap, nudge the red square onto the burned one: the arrows move it, the
              other buttons size it. The frame starts again after each nudge.
            </li>
          </ol>
          <div className="red-dot-pad">
            <div className="red-dot-arrows">
              <span />{nb("↑", "Move the red frame up 0.1 mm", (b) => move(0, 0.1, b))}<span />
              {nb("←", "Move the red frame left 0.1 mm", (b) => move(-0.1, 0, b))}
              <button className="btn small" title="Back to no offset and no scale" onClick={() => set({ redDotOffsetX: 0, redDotOffsetY: 0, redDotScaleX: 1, redDotScaleY: 1 })}>Reset</button>
              {nb("→", "Move the red frame right 0.1 mm", (b) => move(0.1, 0, b))}
              <span />{nb("↓", "Move the red frame down 0.1 mm", (b) => move(0, -0.1, b))}<span />
            </div>
            <div className="red-dot-sizes">
              {nb("Wider", "Make the red frame 0.1 % wider", (b) => size(0.001, 0, b))}
              {nb("Narrower", "Make the red frame 0.1 % narrower", (b) => size(-0.001, 0, b))}
              {nb("Taller", "Make the red frame 0.1 % taller", (b) => size(0, 0.001, b))}
              {nb("Shorter", "Make the red frame 0.1 % shorter", (b) => size(0, -0.001, b))}
            </div>
          </div>
          <p className="muted-text">
            Offset {r(g.redDotOffsetX, 2)} × {r(g.redDotOffsetY, 2)} mm, scale {r(g.redDotScaleX || 1, 4)} × {r(g.redDotScaleY || 1, 4)}.
            Save the Laser Settings to keep them.
          </p>
          <div className="grid2">
            <Num label="Power" unit="%" value={v.power} min={1} max={100} step={1} onChange={(power) => setBurn({ power })} />
            <Num label="Speed" unit="mm/s" value={v.speed} min={1} step={50} onChange={(speed) => setBurn({ speed })} />
          </div>
          {!ready && <p className="galvo-cal-warn">Connect to this laser first (Laser panel), then come back here.</p>}
          {err && <p className="galvo-cal-warn">{err}</p>}
        </div>
        <footer>
          <button className="btn" disabled={!ready || !!busy || (running && !framing)} onClick={frame}>{framing ? "Stop Frame" : "Frame"}</button>
          {running && !framing && <button className="btn" onClick={() => stopLaser()}>Stop</button>}
          <span style={{ flex: 1 }} />
          <button className="btn" disabled={!ready || !!busy || running} onClick={burn}>Burn</button>
          <button className="btn primary" onClick={onClose}>Done</button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
