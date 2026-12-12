// The Virtual Laser's own window (it opens on Connect and Start). Each tab's virtual laser has
// a view of its own here, kept (burns and all) while another one is shown.
import { useEffect, useState } from "react";
import { joinSimLink, type SimSource } from "../lib/simLink";
import { reloadPrefs, getPrefs } from "../lib/prefs";
import { applyTheme, prefTheme, loadCustomThemes } from "../lib/themes";
import { Sim3D } from "./Sim3D";

export function SimWindow() {
  const [view, setView] = useState<{ lasers: SimSource[]; shown: string | null }>({ lasers: [], shown: null });
  useEffect(() => {
    const leave = joinSimLink((lasers, shown) => setView({ lasers, shown }));
    // a theme picked in the main window's Preferences
    const onStorage = () => {
      reloadPrefs();
      loadCustomThemes().then(() => applyTheme(prefTheme(getPrefs())));
    };
    window.addEventListener("storage", onStorage);
    return () => {
      leave();
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return (
    <div className="sim-window">
      {view.lasers.map((l) => <Sim3D key={l.tab} src={l} shown={l.tab === view.shown} />)}
    </div>
  );
}
