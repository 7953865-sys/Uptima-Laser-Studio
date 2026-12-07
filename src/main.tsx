import { createRoot } from "react-dom/client";
import App from "./App";
import { lazy, Suspense } from "react";
// the Virtual Laser window's 3D view (three.js, ~0.5 MB) loads only in that window, not with the main one
const SimWindow = lazy(() => import("./ui/SimWindow").then((m) => ({ default: m.SimWindow })));
import { isSimWindow } from "./lib/simLink";
import "./styles.css";
import { getPrefs } from "./lib/prefs";
import { applyTheme, prefTheme, loadCustomThemes } from "./lib/themes";

// macOS draws thin overlay scroll bars itself; Windows and Linux get PiLight's own (styles.css)
if (!/Mac/.test(navigator.platform)) document.documentElement.classList.add("custom-scrollbars");

// colors before the first paint; custom theme files arrive a moment later
applyTheme(prefTheme(getPrefs()));
loadCustomThemes().then(() => applyTheme(prefTheme(getPrefs())));

// the Virtual Laser opens in a window of its own, running this same page in sim mode
createRoot(document.getElementById("root")!).render(isSimWindow() ? <Suspense fallback={null}><SimWindow /></Suspense> : <App />);
