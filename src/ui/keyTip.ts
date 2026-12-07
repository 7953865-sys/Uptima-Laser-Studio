// The key shown in a button's tooltip, from the same places the keys come from: the main menu's keys
// (store `menuKeys`, the current shortcut style's), the OS's Cut / Copy / Paste, and the keys the canvas
// listens for itself (lib/shortcuts.ts). Written the platform's way (⌘ on a Mac, Ctrl elsewhere).
import { useStore } from "../lib/store";
import { t } from "../lib/i18n";
import { usePrefs } from "../lib/prefs";
import { actionKeys, prettyKey, ZOOM_KEYS } from "../lib/shortcuts";

const mac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
const FIXED: Record<string, string> = { "edit.cut": "CmdOrCtrl+X", "edit.copy": "CmdOrCtrl+C", "edit.paste": "CmdOrCtrl+V" };
/** buttons whose command has another id for the same thing */
const SAME: Record<string, string> = { "arrange.rotate90": "arrange.rotateCW" };

/** `tip(id, label, more?)` → "Label (⌘G)more", or "Labelmore" when the command has no key. */
export function useKeyTip(): (id: string, label: string, more?: string) => string {
  const menuKeys = useStore((s) => s.menuKeys);
  const lb = usePrefs().lightburnKeys;
  return (id, label, more = "") => {
    const cmd = SAME[id] ?? id;
    const accel = menuKeys[cmd] ?? menuKeys[id] ?? FIXED[cmd];
    let k = accel ? prettyKey(accel, mac) : "";
    if (!k && cmd === "edit.delete") k = mac ? "⌫" : "Delete";
    if (!k) {
      const z = Object.entries(ZOOM_KEYS).find(([, a]) => a.id === cmd)?.[0];
      if (z) k = prettyKey(`CmdOrCtrl+${z}`, mac);
    }
    if (!k) k = Object.entries(actionKeys(lb)).find(([, a]) => a.id === cmd)?.[0].toUpperCase() ?? "";
    return `${k ? t("{label} ({key})", { label, key: k }) : label}${more}`;
  };
}
