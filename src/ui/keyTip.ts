// The key shown in a button's tooltip, from the same places the keys come from: the main menu's keys
// (store `menuKeys`, the current shortcut style's), the OS's Cut / Copy / Paste, and the keys the canvas
// listens for itself (lib/shortcuts.ts). Written the platform's way (⌘ on a Mac, Ctrl elsewhere).
import { useStore } from "../lib/store";
import { t } from "../lib/i18n";
import { prettyKey } from "../lib/shortcuts";

const mac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
const FIXED: Record<string, string> = { "edit.cut": "CmdOrCtrl+X", "edit.copy": "CmdOrCtrl+C", "edit.paste": "CmdOrCtrl+V" };
/** buttons whose command has another id for the same thing */
const SAME: Record<string, string> = { "arrange.rotate90": "arrange.rotateCW" };

/** `tip(id, label, more?)` → "Label (⌘G)more", or "Labelmore" when the command has no key. */
export function useKeyTip(): (id: string, label: string, more?: string) => string {
  const keyMap = useStore((s) => s.keyMap);
  return (id, label, more = "") => {
    const cmd = SAME[id] ?? id;
    const accel = keyMap[cmd]?.[0] ?? keyMap[id]?.[0] ?? FIXED[cmd];
    let k = accel ? prettyKey(accel, mac) : "";
    if (!k && cmd === "edit.delete") k = mac ? "⌫" : "Delete";
    return `${k ? t("{label} ({key})", { label, key: k }) : label}${more}`;
  };
}
