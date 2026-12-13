// The edit badge at the top-right corner of a selected picture, as text and shapes have (the user, 2026-12-13).
// Click it for the Adjust Image dialog (no longer on the right-click menu).
import { itemBox } from "../lib/geom";
import { t } from "../lib/i18n";
import { setState, useStore } from "../lib/store";
import { PencilIcon } from "./ShapeBadge";

type View = { scale: number; ox: number; oy: number };

export function ImageBadge({ view }: { view: View }) {
  const tool = useStore((s) => s.tool);
  const it = useStore((s) => (s.selection.length === 1 ? s.doc.items.find((i) => i.id === s.selection[0]) : undefined));
  if (tool !== "select" || it?.kind !== "image") return null;
  const b = itemBox(it);
  if (![b.minX, b.minY, b.maxX, b.maxY].every(isFinite)) return null;
  // just outside the top-right corner, clear of the corner handle (where text and shapes have theirs)
  const left = b.maxX * view.scale + view.ox + 8;
  const top = b.minY * view.scale + view.oy - 26;
  return (
    <button
      className="text-badge shape-badge"
      style={{ left, top }}
      title={t("Adjust Image…")}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={() => setState({ imageAdjustId: it.id })}
    >
      <PencilIcon />
    </button>
  );
}
