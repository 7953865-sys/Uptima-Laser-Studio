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
import { applyMcpPrefs, mcpSetup } from "../lib/mcp";
import { api, inTauri, type McpInfo } from "../lib/api";


export function PreferencesDialog() {
  const open = useStore((s) => s.prefsOpen);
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
            <button className="on">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4" /></svg>
              Editor
            </button>
          </nav>
          <div className="prefs-body">
            <div className="prefs-col">
<ThemeSection value={p.theme} onChange={pickTheme} onEdit={() => { ok(); setState({ themeEditor: p.theme }); }} />
<section>
                <h3>Units</h3>
                <Segmented<Units> value={units} onChange={setU} options={[["mm", "Millimetres"], ["in", "Inches"]]} />
              </section>
<section>
                <h3>Grid & snapping</h3>
                <Toggle label="Show the grid" value={p.showGrid} onChange={(showGrid) => up({ showGrid })} />
                <Toggle label="Snap to the grid" value={p.snapGridDefault} onChange={(snapGridDefault) => up({ snapGridDefault })} />
                <Num label="Grid snap step (0 = automatic)" unit="mm" value={p.snapStep} min={0} max={100} step={0.5} onChange={(snapStep) => up({ snapStep })} hint="Automatic: 1 mm, or 1/16 in when working in inches" />
                <Toggle label="Snap to objects (edges and centres)" value={p.snapObjectsDefault} onChange={(snapObjectsDefault) => up({ snapObjectsDefault })} />
                <div className="muted-text">Hold Alt while dragging to skip snapping for that move.</div>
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
            </div>
            <div className="prefs-col">
<section>
                <h3>Drawing</h3>
                <Toggle label="Switch to the Select tool after drawing a shape" value={p.selectAfterDraw} onChange={(selectAfterDraw) => up({ selectAfterDraw })} hint="Off: the drawing tool stays on so you can draw several in a row" />
                <Toggle label="Cut Selected Graphics on at launch" value={p.cutSelectedDefault} onChange={(cutSelectedDefault) => up({ cutSelectedDefault })} hint="Only send the selected objects to the laser, until you turn it off in the Job tab" />
                <Toggle label="Connect to the last laser at launch" value={p.connectOnStart} onChange={(connectOnStart) => up({ connectOnStart })} hint="PiLight connects the way it did last time; if the laser is off, it just notes that in the console" />
              </section>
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
              <h3>Imported pictures</h3>
              <Num label="Resolution" unit="dpi" value={p.imageDpi} min={10} max={5000} step={10} onChange={(imageDpi) => up({ imageDpi: Math.round(imageDpi) })} hint="Sets their starting size: 254 dpi makes each pixel 0.1 mm" />
              <Toggle label="Shrink large imports to fit the work area" value={p.fitImports} onChange={(fitImports) => up({ fitImports })} hint="Pictures bigger than the bed are scaled down to about 60 % of it" />
            </section>
<section>
<h3>Saving &amp; start-up</h3>
                <Num label="Autosave every" unit="min" value={p.autosaveMinutes} min={0} max={60} step={0.5} onChange={(autosaveMinutes) => up({ autosaveMinutes })} hint="Unsaved work is kept safe this often, and offered back if PiLight closes unexpectedly. 0 turns it off." />
              
                <Toggle label="Check for updates when PiLight opens" value={p.checkUpdatesOnStart} onChange={(checkUpdatesOnStart) => up({ checkUpdatesOnStart })} hint="If a newer PiLight is out, it says so and asks before installing. Help ▸ Check for Updates any time." />
                <Toggle label="Show Getting Started every time PiLight opens" value={p.welcomeEveryLaunch} onChange={(welcomeEveryLaunch) => up({ welcomeEveryLaunch })} hint="It's always in Help ▸ Getting Started" />
              </section>
<AssistantSection p={p} up={up} />
            </div>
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
      <h3>Appearance</h3>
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
        <button className="btn small primary" onClick={onEdit} title="Change this theme's colours with colour pickers (built-in themes are saved as your own copy). Saves your preferences first.">Edit colours…</button>
        <button className="btn small" onClick={copy} title="Write this theme to a file in your themes folder, ready to edit">Make an editable copy</button>
        <button className="btn small" onClick={() => invoke("themes_reveal").catch((e) => toast(String(e), "error"))} title="Your theme files live here">Themes folder</button>
        <button className="btn small" onClick={() => loadCustomThemes().then(() => applyTheme(value))} title="Read the theme files again after editing them">Reload</button>
      </div>
      {problems.map((m) => <div key={m} className="warning">{m}</div>)}
      <div className="muted-text">Edit colours… makes your own theme with colour pickers. Theme files can also be shared and edited by hand: see docs/THEMES.md.</div>
    </section>
  );
}

/** Preferences ▸ Assistant: let AI assistants (Claude…) work in PiLight over MCP, and how to connect them. */
function AssistantSection({ p, up }: { p: Prefs; up: (patch: Partial<Prefs>) => void }) {
  const [info, setInfo] = useState<McpInfo | null>(null);
  // what's running now (the saved settings), for the status line and this program's path
  useEffect(() => {
    if (!inTauri) return;
    const saved = getPrefs();
    api.mcpConfig(saved.mcpEnabled, saved.mcpAllowMotion).then(setInfo).catch(() => {});
  }, []);
  const exe = info?.exe ?? "";
  const { desktop, code } = mcpSetup(exe);
  const copy = (text: string, what: string) => navigator.clipboard.writeText(text).then(() => toast(`${what} copied.`)).catch(() => toast("Couldn't copy.", "error"));
  const saved = getPrefs().mcpEnabled;
  return (
    <section>
      <h3>Assistant</h3>
      <Toggle
        label="Let AI assistants work in PiLight"
        value={p.mcpEnabled}
        onChange={(mcpEnabled) => up({ mcpEnabled })}
        hint="Claude and other assistants that speak MCP can read and edit the open design, set layers and prepare the job. They can never start the laser: only you can, with Start."
      />
      <Toggle
        label="Let them move the laser (laser off)"
        value={p.mcpAllowMotion}
        onChange={(mcpAllowMotion) => up({ mcpAllowMotion })}
        hint="Home, jog, frame and turn the rotary. Leave off if anyone might have their hands in the machine."
      />
      <button className="link-btn" onClick={() => setState({ prefsOpen: false, helpOpen: "assistant" })}>How it works and how to connect…</button>
      {p.mcpEnabled && (
        <>
          <div className="muted-text">
            {!saved ? "Click OK to switch it on." : info?.error ? `Not running: ${info.error}` : info?.running ? `Listening on this computer only (port ${info.port}).` : "Starting…"}
          </div>
          {exe && (
            <>
              <div className="muted-text">Claude Desktop: Settings ▸ Developer ▸ Edit Config, add this, then restart Claude.</div>
              <pre className="mcp-snippet">{desktop}</pre>
              <div className="row">
                <button className="btn small" onClick={() => copy(desktop, "Claude Desktop settings")}>Copy for Claude Desktop</button>
                <button className="btn small" onClick={() => copy(code, "Claude Code command")} title={code}>Copy Claude Code command</button>
              </div>
            </>
          )}
        </>
      )}
    </section>
  );
}
