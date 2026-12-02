// Editing text right on the design: double-click a text (or place one with the Text tool)
// and type over it. Enter starts a new line; Esc or clicking elsewhere finishes. The text is
// re-rendered once, when editing ends; emptying it deletes the text. Font, size and spacing
// stay on the Text toolbar (they apply to the whole text).
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { editText } from "../lib/actions";
import { itemBox } from "../lib/geom";
import { commit, getState, setState, useStore } from "../lib/store";
import type { VectorItem } from "../lib/types";

type View = { scale: number; ox: number; oy: number };

export function TextInPlace({ view }: { view: View }) {
  const id = useStore((s) => s.textEditId);
  const it = useStore((s) => s.doc.items.find((i) => i.id === id)) as VectorItem | undefined;
  if (!id || !it || it.kind !== "vector" || !it.text) return null;
  return <Editor key={id} it={it} view={view} />;
}

function Editor({ it, view }: { it: VectorItem; view: View }) {
  const spec = it.text!;
  const [text, setText] = useState(spec.content);
  const ta = useRef<HTMLTextAreaElement>(null);
  const done = useRef(false);
  const latest = useRef(text);
  latest.current = text;

  const finish = () => {
    if (done.current) return;
    done.current = true;
    const text = latest.current;
    if (getState().textEditId === it.id) setState({ textEditId: null });
    if (text === spec.content) return;
    if (!text.trim()) {
      // nothing left: the text goes
      const d = getState().doc;
      commit({ ...d, items: d.items.filter((i) => i.id !== it.id) });
      setState({ selection: [] });
      return;
    }
    editText(it.id, { ...spec, content: text });
  };

  // open with everything selected, so typing replaces it
  useLayoutEffect(() => {
    const el = ta.current;
    if (el) { el.focus(); el.select(); }
  }, []);
  // finish if this text stops being edited some other way (undo, another tool…)
  useEffect(() => () => { if (!done.current) finish(); }, []);

  const b = itemBox(it);
  const fontPx = Math.max(6, spec.size * view.scale);
  const lines = text.split("\n");
  const longest = Math.max(1, ...lines.map((l) => l.length));
  const left = (isFinite(b.minX) ? b.minX : 0) * view.scale + view.ox;
  const top = (isFinite(b.minY) ? b.minY : 0) * view.scale + view.oy;
  const boxW = isFinite(b.maxX) ? (b.maxX - b.minX) * view.scale : 0;
  const align = spec.onPath ? "left" : spec.align ?? "left";
  return (
    <textarea
      ref={ta}
      className="text-in-place"
      value={text}
      spellCheck={false}
      rows={lines.length}
      wrap="off"
      style={{
        left: left - 4,
        top: top - fontPx * 0.25 - 3,
        width: Math.max(boxW, longest * fontPx * 0.62) + 14,
        fontFamily: `"${spec.font}", sans-serif`,
        fontSize: fontPx,
        lineHeight: spec.lineSpacing ?? 1.2,
        fontWeight: spec.bold ? 700 : 400,
        fontStyle: spec.italic ? "italic" : "normal",
        letterSpacing: (spec.letterSpacing ?? 0) * view.scale,
        textAlign: align,
      }}
      onChange={(e) => setText(e.target.value)}
      onBlur={finish}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) { e.preventDefault(); finish(); }
      }}
      onPointerDown={(e) => e.stopPropagation()}
    />
  );
}
