import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";
import { getPrefs } from "./lib/prefs";
import { applyTheme, loadCustomThemes } from "./lib/themes";

// colours before the first paint; custom theme files arrive a moment later
applyTheme(getPrefs().theme);
loadCustomThemes().then(() => applyTheme(getPrefs().theme));

createRoot(document.getElementById("root")!).render(<App />);
