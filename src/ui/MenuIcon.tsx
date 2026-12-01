// Icons shared by the toolbars and the menus (src/lib/icons.json, keyed by
// menu command id). The Rust side draws the same shapes into the native menus.
import ICONS from "../lib/icons.json";

export type IconSpec = { d: string; fill?: string; dash?: string };
export const ICON_SPECS = ICONS as Record<string, IconSpec>;

export function MenuIcon({ id, size = 18 }: { id: string; size?: number }) {
  const ic = ICON_SPECS[id];
  if (!ic) return null;
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d={ic.d} />
      {ic.dash && <path d={ic.dash} strokeDasharray="2 2.5" />}
      {ic.fill && <path d={ic.fill} fill="currentColor" stroke="none" />}
    </svg>
  );
}
