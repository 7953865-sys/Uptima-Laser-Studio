// The Virtual Laser's own window (opened with ⌘2 or the toolbar's virtual laser button).
import { useEffect } from "react";
import { events } from "../lib/api";
import { burnBus, clearBus, getState, setState, useStore } from "../lib/store";
import { joinSimLink } from "../lib/simLink";
import { reloadPrefs, getPrefs } from "../lib/prefs";
import { applyTheme, prefTheme, loadCustomThemes } from "../lib/themes";
import { Sim3D } from "./Sim3D";

export function SimWindow() {
  const machine = useStore((s) => s.machine);
  useEffect(() => {
    const leave = joinSimLink(() => clearBus.forEach((f) => f()));
    // the laser's own events reach this window directly: only those of the laser the main window says (laser tabs)
    const mine = (sid: number) => sid === getState().session;
    const subs = [
      events.status((status, sid) => mine(sid) && setState({ status })),
      events.burns((b, sid) => mine(sid) && burnBus.forEach((f) => f(b))),
      events.closed((sid) => mine(sid) && setState({ connected: false, status: null })),
    ];
    // a theme picked in the main window's Preferences
    const onStorage = () => {
      reloadPrefs();
      loadCustomThemes().then(() => applyTheme(prefTheme(getPrefs())));
    };
    window.addEventListener("storage", onStorage);
    return () => {
      leave();
      subs.forEach((p) => p.then((u) => u()));
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return (
    <div className="sim-window">
      {machine ? <Sim3D /> : <div className="sim-empty muted-text">Choose a laser in the PiLight window to see it here.</div>}
    </div>
  );
}
