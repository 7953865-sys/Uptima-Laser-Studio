import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import { getPrefs } from "./lib/prefs";
import { applyTheme, loadCustomThemes } from "./lib/themes";

// macOS draws thin overlay scroll bars itself; Windows and Linux get PiLight's own (styles.css)
if (!/Mac/.test(navigator.platform)) document.documentElement.classList.add("custom-scrollbars");

// colours before the first paint; custom theme files arrive a moment later
applyTheme(getPrefs().theme);
loadCustomThemes().then(() => applyTheme(getPrefs().theme));

createRoot(document.getElementById("root")!).render(<App />);
