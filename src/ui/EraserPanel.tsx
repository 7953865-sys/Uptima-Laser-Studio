// The eraser's window: how big it is. (No choice of what it does: the swipe tells, across cuts and along erases.) Open while the eraser is in hand.
import { setState } from "../lib/store";
import { getPrefs, setPrefs, usePrefs } from "../lib/prefs";
import { MenuIcon } from "./MenuIcon";
import { t } from "../lib/i18n";

const SIZES = [["small", t("Small")], ["medium", t("Medium")], ["large", t("Large")]] as const;

export function EraserPanel() {
  const { eraserSize } = usePrefs();
  return (
    <div className="shapes-pop array-pop eraser-pop">
      <div className="mini-title">{t("Eraser")}</div>
      <div className="array-kinds">
        {SIZES.map(([k, name]) => (
          <button key={k} className={`er-${k}${eraserSize === k ? " on" : ""}`} title={name} aria-label={name} onClick={() => setPrefs({ ...getPrefs(), eraserSize: k })}>
            <MenuIcon id="tools.eraser" size={20} />
          </button>
        ))}
      </div>
      <div className="row array-ok">
        <button className="btn small" title={t("Put the eraser away (Esc)")} onClick={() => setState({ tool: "select" })}>{t("Done")}</button>
      </div>
    </div>
  );
}
