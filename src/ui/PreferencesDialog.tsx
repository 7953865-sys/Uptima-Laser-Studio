// PiLight ▸ Preferences… (⌘,): how the editor behaves. Changes apply on OK.
import { useEffect, useState } from "react";
import { getState, setState, useStore } from "../lib/store";
import { DEFAULT_PREFS, getPrefs, setPrefs, type Prefs } from "../lib/prefs";
import { setUnits } from "../lib/actions";
import type { Units } from "../lib/units";
import { Num, Segmented, Toggle, PopSelect } from "./fields";
import { FontPicker } from "./FontPicker";
import { invoke } from "@tauri-apps/api/core";
import { BUILTIN_THEMES, SYSTEM_THEME, allThemes, applyTheme, loadCustomThemes, resolveTheme, themeFileJson, themeProblems, useThemeSeq } from "../lib/themes";
import { toast } from "../lib/store";
import { resetToolbars } from "../lib/toolbars";
import { resetLayout } from "../lib/dock";
import { applyMcpPrefs } from "../lib/mcp";
import { api, inTauri, type McpInfo } from "../lib/api";


/** The Preferences tabs, in order. */
const PREF_TABS = [
  ["general", "General"],
  ["canvas", "Canvas"],
] as const;
type PrefTab = (typeof PREF_TABS)[number][0];
const TAB_KEY = "pilight.prefsTab";
function savedTab(): PrefTab {
  try {
    const t = localStorage.getItem(TAB_KEY);
    if (PREF_TABS.some(([id]) => id === t)) return t as PrefTab;
  } catch { /* no storage */ }
  return "general";
}

export function PreferencesDialog() {
  const open = useStore((s) => s.prefsOpen);
  // the tab last looked at comes back next time
  const [tab, setTab] = useState<PrefTab>(savedTab);
  const pickTab = (t: PrefTab) => { setTab(t); try { localStorage.setItem(TAB_KEY, t); } catch { /* no storage */ } };
  const [p, setP] = useState<Prefs>(getPrefs());
  const [units, setU] = useState<Units>(getState().units);
  // start from the saved values each time it opens
  useEffect(() => {
    if (open) { setP(getPrefs()); setU(getState().units); }
  }, [open]);
  if (!open) return null;
  const up = (patch: Partial<Prefs>) => setP({ ...p, ...patch });
  // themes preview live while the dialog is open; Cancel puts the saved one back
  const close = () => { applyTheme(getPrefs().theme); setState({ prefsOpen: false }); };
  const pickTheme = (theme: string) => { up({ theme }); applyTheme(theme); };
  /** Save and use these preferences. */
  const apply = (next: Prefs, nextUnits: Units, closeAfter: boolean) => {
    const old = getPrefs();
    setPrefs(next);
    applyTheme(next.theme);
    if (nextUnits !== getState().units) setUnits(nextUnits);
    // defaults that also make sense to apply straight away
    const now: Partial<ReturnType<typeof getState>> = { snapGrid: next.snapGridDefault, snapObjects: next.snapObjectsDefault };
    if (next.cutSelectedDefault !== old.cutSelectedDefault) now.cutSelected = next.cutSelectedDefault;
    setState({ ...now, ...(closeAfter ? { prefsOpen: false } : {}) });
    if (next.mcpEnabled !== old.mcpEnabled || next.mcpAllowMotion !== old.mcpAllowMotion) {
      applyMcpPrefs().then((info) => {
        if (info?.error && next.mcpEnabled) toast(`Assistant connection: ${info.error}`, "error");
        else if (next.mcpEnabled !== old.mcpEnabled) toast(next.mcpEnabled ? "Assistants can now work in PiLight." : "Assistants are switched off.");
      });
    }
  };
  const ok = () => apply(p, units, true);
  /** Everything back to how PiLight came, straight away: preferences, units, theme, toolbars, panels, window size. */
  const resetAll = () => {
    const d = { ...DEFAULT_PREFS };
    setP(d);
    setU("mm");
    apply(d, "mm", false);
    resetToolbars();
    resetLayout();
    invoke("reset_main_window").catch(() => {});
    toast("Everything is back to how PiLight came.");
  };
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal prefs-dialog">
        <header>
          <h2>Preferences</h2>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="prefs-panel">
          <nav className="prefs-tabs">
            {PREF_TABS.map(([id, label]) => (
              <button key={id} className={tab === id ? "on" : ""} onClick={() => pickTab(id)}>{label}</button>
            ))}
          </nav>
          <div className="prefs-body" key={tab}>
            {tab === "general" && (
              <>
                <div className="prefs-col">
                  <ThemeSection value={p.theme} onChange={pickTheme} onEdit={() => { ok(); setState({ themeEditor: p.theme }); }} />
                  <section>
                    <h3>Saving</h3>
                    <Num label="Autosave every" unit="min" value={p.autosaveMinutes} min={0} max={60} step={0.5} onChange={(autosaveMinutes) => up({ autosaveMinutes })} hint="Unsaved work is kept safe this often, and offered back if PiLight closes unexpectedly. 0 turns it off." />
                  </section>
                </div>
                <div className="prefs-col">
                  <section>
                    <h3>Units</h3>
                    <Segmented<Units> value={units} onChange={setU} options={[["mm", "Millimeters"], ["in", "Inches"]]} />
                  </section>
                  <section>
                    <h3>When PiLight opens</h3>
                    <Toggle label="Cut Selected Graphics on" value={p.cutSelectedDefault} onChange={(cutSelectedDefault) => up({ cutSelectedDefault })} hint="Only send the selected objects to the laser, until you turn it off in the Job tab" />
                    <Toggle label="Check for updates" value={p.checkUpdatesOnStart} onChange={(checkUpdatesOnStart) => up({ checkUpdatesOnStart })} hint="If a newer PiLight is out, it says so and asks before installing. Help ▸ Check for Updates any time." />
                    <Toggle label="Show Getting Started" value={p.welcomeEveryLaunch} onChange={(welcomeEveryLaunch) => up({ welcomeEveryLaunch })} hint="It's always in Help ▸ Getting Started" />
                  </section>
                  <AssistantSection p={p} up={up} />
                </div>
              </>
            )}
            {tab === "canvas" && (
              <>
                <div className="prefs-col">
                  <section>
                    <h3>Grid & snapping</h3>
                    <Toggle label="Show the grid" value={p.showGrid} onChange={(showGrid) => up({ showGrid })} />
                    <Toggle label="Snap to the grid" value={p.snapGridDefault} onChange={(snapGridDefault) => up({ snapGridDefault })} />
                    <Num label="Grid snap step (0 = automatic)" unit="mm" value={p.snapStep} min={0} max={100} step={0.5} onChange={(snapStep) => up({ snapStep })} hint="Automatic: 1 mm, or 1/16 in when working in inches" />
                    <Toggle label="Snap to objects (edges and centers)" value={p.snapObjectsDefault} onChange={(snapObjectsDefault) => up({ snapObjectsDefault })} />
                    <div className="muted-text">Hold Alt while dragging to skip snapping for that move.</div>
                  </section>
                  <section>
                    <h3>Drawing</h3>
                    <Toggle label="Switch to the Select tool after drawing a shape" value={p.selectAfterDraw} onChange={(selectAfterDraw) => up({ selectAfterDraw })} hint="Off: the drawing tool stays on so you can draw several in a row" />
                  </section>
                  <section>
                    <h3>Mouse wheel</h3>
                    <Segmented<"pan" | "zoom">
                      value={p.wheelZooms ? "zoom" : "pan"}
                      onChange={(v) => up({ wheelZooms: v === "zoom" })}
                      options={[["pan", "Scroll pans · ⌘ + scroll zooms", "Best for trackpads"], ["zoom", "Scroll zooms · ⌘ + scroll pans", "Best for a mouse wheel"]]}
                    />
                    <Toggle label="Invert the zoom direction" value={p.invertWheelZoom} onChange={(invertWheelZoom) => up({ invertWheelZoom })} hint="Trackpad pinch-to-zoom isn't affected" />
                  </section>
                  <section>
                    <h3>Keyboard shortcuts</h3>
                    <Segmented<"pilight" | "lightburn">
                      value={p.lightburnKeys ? "lightburn" : "pilight"}
                      onChange={(v) => up({ lightburnKeys: v === "lightburn" })}
                      options={[["pilight", "PiLight", "V N B R E… pick the tools"], ["lightburn", "LightBurn", "L R T B C E align; ⌘ / Ctrl + L R E T draw"]]}
                    />
                    <div className="muted-text">
                      LightBurn's keys for the commands PiLight has; the laser keys stay the same. Help ▸ Keyboard Shortcuts lists
                      the keys in use.
                    </div>
                  </section>
                </div>
                <div className="prefs-col">
                  <section>
                    <h3>New text</h3>
                    <div className="field">
                      <span className="field-label">Default font</span>
                      <FontPicker value={p.textFont} onChange={(textFont) => up({ textFont })} />
                    </div>
                    <Num label="Default height" unit="mm" value={p.textSize} min={0.5} max={500} step={1} onChange={(textSize) => up({ textSize })} />
                    <Toggle label="Bold" value={p.textBold} onChange={(textBold) => up({ textBold })} />
                  </section>
                  <section>
                    <h3>Imported images</h3>
                    <Num label="Resolution" unit="dpi" value={p.imageDpi} min={10} max={5000} step={10} onChange={(imageDpi) => up({ imageDpi: Math.round(imageDpi) })} hint="Sets their starting size: 254 dpi makes each pixel 0.1 mm" />
                    <Toggle label="Anchor new images from their center" value={p.centerAnchorOnImport} onChange={(centerAnchorOnImport) => up({ centerAnchorOnImport })} hint="On: an imported image gets its own center anchor (Position & Size). Off: it gets the anchor last picked. Other objects keep theirs." />
                    <Toggle label="Shrink large imports to fit the work area" value={p.fitImports} onChange={(fitImports) => up({ fitImports })} hint="Pictures bigger than the bed are scaled down to about 60 % of it" />
                    <Toggle label="Convert color images to grayscale" value={p.grayImports} onChange={(grayImports) => up({ grayImports })} hint="Off: color images keep their colors on screen and in saved projects (from the next import or open). The laser always engraves them in gray." />
                    <Toggle label="Show images with adjustments" value={p.showImageAdjustments} onChange={(showImageAdjustments) => up({ showImageAdjustments })} hint="On: shown as they'll engrave, with their image settings (brightness, contrast, dithering…) applied. Off: as imported. Only changes the view: the laser always uses the settings." />
                  </section>
                </div>
              </>
            )}
          </div>
        </div>
        <footer>
          <button className="btn" onClick={resetAll} title="Every preference, the toolbars, the panels and the window size back to how PiLight came, straight away">Reset to Defaults</button>
          <span className="spacer" />
          <button className="btn" onClick={close}>Cancel</button>
          <button className="btn primary" onClick={ok}>OK</button>
        </footer>
      </div>
    </div>
  );
}

/** Preferences ▸ Appearance: pick a theme; make and load your own. */
function ThemeSection({ value, onChange, onEdit }: { value: string; onChange: (id: string) => void; onEdit: () => void }) {
  useThemeSeq(); // the list changes when theme files are reloaded
  const themes = allThemes();
  const custom = themes.filter((t) => t.source);
  const problems = themeProblems();
  const copy = async () => {
    const t = resolveTheme(value);
    const base = t.name.replace(/\s*\(my copy\)$/i, "");
    try {
      const path = await invoke<string>("themes_save", { file: `${base} (my copy).json`, json: themeFileJson(t, `${base} (my copy)`) });
      await loadCustomThemes();
      onChange(`custom:${path.split(/[\\/]/).pop()}`);
      toast(`Saved a copy you can edit: ${path}`);
      invoke("themes_reveal").catch(() => {});
    } catch (e) {
      toast(`Couldn't save the copy: ${e}`, "error");
    }
  };
  return (
    <section>
      <h3>Themes</h3>
      <label className="field">
        <span className="field-label">Theme</span>
        <PopSelect
          value={value}
          onChange={onChange}
          options={[
            { value: SYSTEM_THEME, label: "Match the system (PiLight / PiLight Dark)" },
            ...BUILTIN_THEMES.map((t) => ({ value: t.id, label: t.name, detail: t.dark ? "dark" : undefined, group: "Built in" })),
            ...custom.map((t) => ({ value: t.id, label: t.name, detail: t.dark ? "dark" : undefined, group: "Your themes" })),
          ]}
        />
      </label>
      <div className="row theme-actions">
        <button className="btn small" onClick={copy} title="Write this theme to a file in your themes folder, ready to edit">Make editable copy</button>
        <button className="btn small primary" onClick={onEdit} title="Change this theme's colors with color pickers (built-in themes are saved as your own copy). Saves your preferences first.">Edit colors…</button>
        <button className="btn small" onClick={() => invoke("themes_reveal").catch((e) => toast(String(e), "error"))} title="Your theme files live here">Themes folder</button>
        <button className="btn small" onClick={() => loadCustomThemes().then(() => applyTheme(value))} title="Read the theme files again after editing them">Reload</button>
      </div>
      {problems.map((m) => <div key={m} className="warning">{m}</div>)}
      <div className="muted-text">Edit colors… makes your own theme with color pickers. Theme files can also be shared and edited by hand: see docs/THEMES.md.</div>
    </section>
  );
}

/** Preferences ▸ Assistant: let AI assistants (Claude…) work in PiLight over MCP, and how to connect them. */
function AssistantSection({ p, up }: { p: Prefs; up: (patch: Partial<Prefs>) => void }) {
  const [info, setInfo] = useState<McpInfo | null>(null);
  // what's running now (the saved settings), for the status line
  useEffect(() => {
    if (!inTauri) return;
    const saved = getPrefs();
    api.mcpConfig(saved.mcpEnabled, saved.mcpAllowMotion).then(setInfo).catch(() => {});
  }, []);
  const saved = getPrefs().mcpEnabled;
  return (
    <section>
      <h3>AI Assistant</h3>
      <Toggle
        label="Let AI assistants work in PiLight"
        value={p.mcpEnabled}
        onChange={(mcpEnabled) => up({ mcpEnabled })}
        hint="Claude and other assistants that speak MCP can read and edit the open design, set layers and prepare the job. They can never start the laser: only you can, with Start."
      />
      <Toggle
        label="AI assistants can move laser (laser will not fire)"
        value={p.mcpAllowMotion}
        onChange={(mcpAllowMotion) => up({ mcpAllowMotion })}
        hint="Home, jog, frame and turn the rotary. Leave off if anyone might have their hands in the machine."
      />
      {p.mcpEnabled && (
        <div className="muted-text">
          {!saved ? "Click OK to switch it on." : info?.error ? `Not running: ${info.error}` : info?.running ? `Listening on this computer only (port ${info.port}).` : "Starting…"}
        </div>
      )}
      {/* the setup text and Copy buttons are in the help, so turning this on doesn't make the tab scroll */}
      <button className="link-btn" onClick={() => setState({ prefsOpen: false, helpOpen: "assistant" })}>How it works and how to connect…</button>
    </section>
  );
}
