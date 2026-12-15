// Icons shared by the toolbars, panels and menus (src/lib/icons.json, keyed by id; menu commands use their
// menu id). The icon set in use (Preferences ▸ Icons, src/lib/iconSets.ts) can replace any of them, and
// PiLight's own are drawn at the chosen line weight. The Rust side draws the same shapes into the native menus.
import { ICON_SPECS, scaleWidths, useIconState, type IconSpec } from "../lib/iconSets";

export { ICON_SPECS };
export type { IconSpec };

export function MenuIcon({ id, size = 18, className }: { id: string; size?: number; className?: string }) {
  const st = useIconState();
  const own = st.icons[id];
  if (own) {
    return <svg className={className} width={size} height={size} viewBox={own.viewBox} aria-hidden dangerouslySetInnerHTML={{ __html: own.body }} />;
  }
  const ic = ICON_SPECS[id];
  if (!ic) return null;
  const n = ic.box ?? 24;
  const k = st.weight;
  return (
    <svg className={className} width={size} height={size} viewBox={`0 0 ${n} ${n}`} fill="none" stroke="currentColor" strokeWidth={(ic.w ?? 1.6) * k} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      {ic.d && <path d={ic.d} />}
      {ic.dash && <path d={ic.dash} strokeDasharray="2 2.5" />}
      {ic.fill && <path d={ic.fill} fill="currentColor" stroke="none" />}
      {ic.svg && <g dangerouslySetInnerHTML={{ __html: scaleWidths(ic.svg, k) }} />}
    </svg>
  );
}

/** Any icon in the app, by id (the same as MenuIcon). */
export const Icon = MenuIcon;
