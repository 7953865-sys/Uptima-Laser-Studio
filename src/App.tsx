import { dropTaker } from "./lib/dropTarget";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { api, events, inTauri } from "./lib/api";
import { laserKey, toolKeyLabel } from "./lib/shortcuts";
import { burnBus, getState, inBackground, inTab, log, setState, tabOfSession, toast as showToast, useStore, type Tool } from "./lib/store";
import {
  copySelection, cutSelection, generateNow, refreshVariableText, initSeries, autosaveTick, offerRecovery, requestClose, handleMenu, importFile, pasteClipboard,
} from "./lib/actions";
import { DesignCanvas } from "./ui/DesignCanvas";
import { LaserTabs } from "./ui/LaserTabs";
import { nextTab } from "./lib/tabs";
import { DockSidebar, FloatingPanes } from "./ui/Dock";
import { Toolbars } from "./ui/Toolbars";
import { MenuIcon } from "./ui/MenuIcon";
import { PreferencesDialog } from "./ui/PreferencesDialog";
import { ThemeEditor } from "./ui/ThemeEditor";
import { AboutDialog } from "./ui/AboutDialog";
import { UpdateDialog, checkAtStart } from "./ui/UpdateDialog";
import { initMcp } from "./lib/mcp";
import { AddLaserWizard } from "./ui/AddLaserWizard";
import { usePrefs } from "./lib/prefs";
import { ArrayButton } from "./ui/ArrayTool";
import { t } from "./lib/i18n";
import { GcodeView } from "./ui/GcodeView";
import { BoxMaker } from "./ui/BoxMaker";
import { BarcodeDialog } from "./ui/BarcodeTool";
import { jobProgress, loadJobs, onJobEnd } from "./lib/jobLog";
import { systemFonts } from "./ui/FontPicker";
import { MachineDialog } from "./ui/MachineDialog";
import { SetupChecklist } from "./ui/SetupChecklist";
import { DeviceOnlineWindow, LaserDeviceEditorWindow, LaserDevicesWindow } from "./ui/LaserDeviceEditor";
import { MaterialTestDialog } from "./ui/MaterialTestDialog";
import { OffsetDialog } from "./ui/OffsetDialog";
import { ArtLibrary } from "./ui/ArtLibrary";
import { ImageAdjustDialog } from "./ui/ImageAdjustDialog";
import { EditItemDialog } from "./ui/EditItemDialog";
import { LaserTestWizard } from "./ui/LaserTestWizard";
import { PairingPrompt } from "./ui/PairingPrompt";
import { GettingStarted, ShortcutsDialog, shouldWelcome } from "./ui/HelpDialogs";
import { AssistantHelp } from "./ui/AssistantHelp";
import { FeedbackDialog } from "./ui/FeedbackDialog";
import { MaterialLibrary } from "./ui/MaterialLibrary";
import { CameraAlign } from "./ui/CameraAlign";
import { CalibrateDialog } from "./ui/CalibrateDialog";
import { HeadCamera } from "./ui/HeadCamera";
import { XTOOL_FIELD, headCamPhoto, refreshXtoolField } from "./lib/cameraRuntime";
import { PdfPagePicker } from "./ui/PdfPagePicker";
import { loadCalibs } from "./lib/cameraRuntime";
import { initLibrary } from "./lib/libraryActions";
import { catalog, lastMachineId, loadMachineSettings, machineList, patchMachine, rememberChoice } from "./lib/machineSettings";
import { reportedModelPatch } from "./lib/pidev/deviceUpdates";
import { RailSpinner } from "./ui/RailSpinner";
import { LIBRARY, iconPath, libInfo } from "./lib/shapeLibrary";
import { initSimLink } from "./lib/simLink";
import { watchFirstJobs } from "./lib/verifyLaser";
import { autoConnect, canRound, radiusOf, setCornerRadius, setMaterialHeight, setShapeSides, sidedShapes, hasCount, countRange } from "./lib/actions";
import { showFieldMenu } from "./ui/contextMenu";

/** Node editing: a curve with a node at each end. */
const NODE_ICON = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
    <path d="M5.5 18.5C8 6 16 18 18.5 5.5" />
    <circle cx="5.5" cy="18.5" r="2.4" fill="var(--panel)" />
    <circle cx="18.5" cy="5.5" r="2.4" fill="var(--panel)" />
  </svg>
);

/** Select: the classic Windows arrow pointer, white with a dark outline. */
const POINTER_ICON = (
  <svg width="20" height="20" viewBox="0 0 24 24">
    <path d="M6 2.5V19l4.1-3.9 2.7 6.2 2.6-1.1-2.7-6.1h5.8z" fill="#fff" stroke="#111" strokeWidth="1.3" strokeLinejoin="miter" />
  </svg>
);

/** Pan: an open hand, drawn in the text color like the other tools. */
const PAN_ICON = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M8 13V5.5a1.5 1.5 0 0 1 3 0V11M11 10.5V4a1.5 1.5 0 0 1 3 0v6.5M14 10.5V5.5a1.5 1.5 0 0 1 3 0V12M17 9.5a1.5 1.5 0 0 1 3 0V15a7 7 0 0 1-7 7h-1.2a7 7 0 0 1-5.6-2.8L3.6 15.6a1.6 1.6 0 0 1 2.4-2.1L8 15.5" />
  </svg>
);

// a pen whose tip trails a freeform line
const PEN_ICON = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M8.2 16.3 L18.3 6.2 a1.9 1.9 0 0 0-2.7-2.7 L5.5 13.6 Z" />
    <path d="M5.5 13.6 L4.6 17.2 L8.2 16.3" />
    <path d="M14.3 4.8 l2.7 2.7" />
    <path d="M4.6 17.2 C3.2 18.6 2.6 20.6 4.4 20.6 C6.6 20.6 7.6 18.4 10 18.6 C12.4 18.8 12.6 20.8 15 20.8 C17.2 20.8 18.6 19.4 21 19.2" />
  </svg>
);

// a sharpened pencil whose lead draws a straight line
const LINE_ICON = (
  <svg width="20" height="20" viewBox="0 -1 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9.4 15.4 L20.2 4.6 L17.4 1.8 L6.6 12.6" />
    <path d="M6.6 12.6 L4.2 18.4 L9.4 15.4" />
    <path d="M5 16.5 L4.2 18.4 L6.1 17.6 Z" fill="currentColor" />
    <path d="M15.8 3.4 L18.6 6.2" />
    <path d="M4.2 19.6 H21" />
  </svg>
);

// a large serif T
const TEXT_ICON = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
    <path d="M3 2.5H21V8H19.7Q19.3 5.3 16.8 5.3H13.5V19H16.2V21.5H7.8V19H10.5V5.3H7.2Q4.7 5.3 4.3 8H3Z" />
  </svg>
);

// a ruler, tilted, with tick marks along one edge
const MEASURE_ICON = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
    <g transform="rotate(-45 12 12)">
      <rect x="1.5" y="8" width="21" height="8" rx="1" />
      <path d="M5 8v3M8 8v2M11 8v3M14 8v2M17 8v3M20 8v2" />
    </g>
  </svg>
);

// Rectangle, ellipse, polygon and star live in the Shapes flyout (BASIC_SHAPES); the rail's order is set where it's
// drawn (ToolGroupButton)
const TOOLS: { id: Tool; icon: ReactNode; label: string }[] = [
  { id: "select", icon: POINTER_ICON, label: t("Select & move") },
  { id: "text", icon: TEXT_ICON, label: t("Text") },
  { id: "node", icon: NODE_ICON, label: t("Edit nodes (or double-click a shape)") },
  { id: "pen", icon: PEN_ICON, label: t("Pen — click for corners, drag for curves") },
  { id: "line", icon: LINE_ICON, label: t("Line / polyline") },
  { id: "measure", icon: MEASURE_ICON, label: t("Measure — drag between two points") },
  { id: "pan", icon: PAN_ICON, label: t("Pan") },
];

function inField() {
  const a = document.activeElement as HTMLElement | null;
  return !!a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA");
}

/** Text highlighted on the page (the console, the G-code view…): Copy copies that, not the design. */
function textSelected() {
  const sel = window.getSelection();
  return !!sel && !sel.isCollapsed && sel.toString().length > 0;
}

export default function App() {
  const view = useStore((s) => s.view);
  const tool = useStore((s) => s.tool);
  const toast = useStore((s) => s.toast);
  const machine = useStore((s) => s.machine);
  const outFor = useStore((s) => s.outputFor);
  const doc = useStore((s) => s.doc);

  // an unverified laser's first finished job asks whether it works (verifyLaser.ts)
  useEffect(() => watchFirstJobs(), []);

  // bootstrap + backend events
  useEffect(() => {
    if (!inTauri) return;
    loadMachineSettings().then(() =>
      api.presets().then((list) => {
        const ms = machineList(list);
        setState({ machines: ms, machine: getState().machine ?? ms.find((m) => m.id === lastMachineId()) ?? ms[0] ?? null });
        // laser devices the user installed join the list; then lasers set up from devices take newer versions' values
        import("./lib/pidev/installed").then(async (d) => { await d.loadInstalledDevices(); d.updateLasersFromDevices(); }).catch(() => {});
        // machines are known now, so a recovered project can pick its own
        offerRecovery();
        // no lasers yet: set one up first; otherwise the welcome, if it's due
        if (!ms.length) setState({ addLaserOpen: true });
        else if (shouldWelcome()) setState({ helpOpen: "start" });
        // and connect to the last-used laser, if that's switched on
        if (ms.length) autoConnect();
      }),
    );
    // the close button asks before throwing unsaved work away
    const unClose = getCurrentWindow().onCloseRequested((e) => {
      e.preventDefault();
      requestClose();
    });
    api.drivers().then((drivers) => setState({ drivers }));
    checkAtStart();
    // AI assistants (Preferences ▸ Assistant)
    const unMcp = initMcp();
    initLibrary();
    loadJobs();
    const unSeries = initSeries();
    // the Virtual Laser window, when open, follows the laser and the job
    const unSim = initSimLink(generateNow);
    systemFonts(); // read the installed fonts in the background, ready for the text tool
    loadCalibs();
    // Each laser's events go to its tab (laser tabs): the front tab's as before tabs, a background tab's on its state
    // put in place for a moment (`inTab`; only what's done at once). Session 0 isn't a connection's (the laser test's
    // pairing): the front tab's. A connection no tab has (an old one closing) is ignored.
    const route = (sid: number, f: () => void, frontOnly = false) => {
      const tab = sid === 0 ? getState().tabId : tabOfSession(sid);
      if (!tab) return;
      if (tab === getState().tabId) f();
      else if (!frontOnly) inTab(tab, f);
    };
    // the laser (or file) of the background tab whose state is in place, for its toasts
    const backgroundName = () => getState().machine?.name || t("Another tab");
    // a background tab's job ends: say how, with which laser
    const unEnd = onJobEnd((r) => {
      if (!inBackground()) return;
      const name = backgroundName();
      if (r === "finished") showToast(t("{laser}: the job is done.", { laser: name }));
      else if (r === "stopped") showToast(t("{laser}: the job stopped.", { laser: name }), "error");
      else if (r === "errors") showToast(t("{laser}: the job ended with errors.", { laser: name }), "error");
    });
    const subs = [
      events.console((m, sid) =>
        route(sid, () => {
          log(m);
          // a background tab's laser reports a problem: say so, with which laser
          if (m.dir === "error" && inBackground()) showToast(`${backgroundName()}: ${m.text}`, "error");
          // a job that never got as far as uploading (laser busy, pairing refused…): the error says why
          if (m.dir === "error" && getState().upload) setState({ upload: null });
          // the laser has the job and waits for its button: say so where people look
          if (m.dir === "info" && m.text.startsWith("Ready ✓")) showToast(m.text, "info");
        }),
      ),
      // a looping frame ends when the laser goes idle again (stopped, or it ended by itself)
      events.status((status, sid) => route(sid, () => setState(status?.state === "Idle" ? { status, framing: false } : { status }))),
      events.progress((progress, sid) =>
        route(sid, () => {
          setState({ progress });
          jobProgress(progress);
        }),
      ),
      // the burns are drawn for the tab in front (the Virtual Laser window follows it too)
      events.burns((b, sid) => route(sid, () => burnBus.forEach((f) => f(b)), true)),
      events.closed((sid) =>
        route(sid, () =>
          setState({ connected: false, status: null, framing: false, measuring: false, heightPicking: false, laserModel: "", upload: null }),
        ),
      ),
      events.upload((u, sid) =>
        route(sid, () => setState({ upload: u.state === "sending" ? { state: "sending", kb: u.kb, since: getState().upload?.since ?? Date.now() } : null })),
      ),
      events.model((laserModel, sid) =>
        route(sid, () => {
          setState({ laserModel });
          // an xTool added by hand: take the driver profile and options of the model it says it is
          const m = getState().machine;
          const p = m && reportedModelPatch(catalog(), m, laserModel);
          if (p) {
            const changed = JSON.stringify(p.options) !== JSON.stringify(m!.options ?? {});
            patchMachine(p);
            if (changed) log({ dir: "info", text: `This laser says it's a ${laserModel}: PiLight now uses that model's settings. Reconnect for its camera and Measure.` });
          }
        }),
      ),
      // photos are asked for from the tab in front
      events.photo((m, sid) => route(sid, () => void headCamPhoto(m), true)),
      events.height(({ height }, sid) =>
        route(sid, () => {
          // the target is only shown while measuring
          setState({ measuring: false, heightPicking: false });
          if (height != null) setMaterialHeight(height, "measured");
          // xTool galvos (F2 Ultra): the camera rides on the lift, so its photo is right for the surface
          // it just focused on: take a fresh one, as xTool Studio does after measuring (in front only: it waits)
          const st = getState();
          if (height != null && tabOfSession(sid) === st.tabId && st.machine?.motion === "galvo" && st.cameraCalibs[st.machine.id]?.source === XTOOL_FIELD)
            refreshXtoolField().catch(() => {});
        }),
      ),
      events.menu(handleMenu),
    ];
    const dd = getCurrentWebview().onDragDropEvent(async (e) => {
      if (e.payload.type !== "drop") return;
      // a dialog that takes files (the galvo calibration photo) gets them instead of the design
      const take = dropTaker();
      if (take) return take(e.payload.paths);
      for (const p of e.payload.paths) await importFile(p);
    });
    // laser shortcuts (no menu for them; see LASER_KEYS)
    const laserKeys = (e: KeyboardEvent) => {
      // ⌃Tab / ⌃⇧Tab: the next or previous laser tab
      if (e.key === "Tab" && e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        nextTab(e.shiftKey ? -1 : 1);
        return;
      }
      const id = laserKey(e);
      if (!id) return;
      e.preventDefault();
      handleMenu(id);
    };
    window.addEventListener("keydown", laserKeys);
    const copy = (e: ClipboardEvent) => { if (!inField() && !textSelected()) { copySelection(); e.preventDefault(); } };
    const cut = (e: ClipboardEvent) => { if (!inField()) { cutSelection(); e.preventDefault(); } };
    const paste = (e: ClipboardEvent) => { if (!inField()) { pasteClipboard(); e.preventDefault(); } };
    document.addEventListener("copy", copy);
    document.addEventListener("cut", cut);
    document.addEventListener("paste", paste);
    // no browser menu (Reload, Inspect, Look Up…) anywhere; text fields get PiLight's own edit menu
    const noBrowserMenu = (e: MouseEvent) => {
      if (e.defaultPrevented) return; // a menu of PiLight's own is already showing
      const t = e.target as HTMLElement | null;
      e.preventDefault();
      if (t?.closest("input, textarea, [contenteditable='true']")) showFieldMenu().catch(() => {});
    };
    document.addEventListener("contextmenu", noBrowserMenu);
    return () => {
      subs.forEach((p) => p.then((u) => u()));
      dd.then((u) => u());
      unSeries();
      unEnd();
      unSim();
      unMcp();
      unClose.then((u) => u());
      document.removeEventListener("copy", copy);
      window.removeEventListener("keydown", laserKeys);
      document.removeEventListener("cut", cut);
      document.removeEventListener("paste", paste);
      document.removeEventListener("contextmenu", noBrowserMenu);
    };
  }, []);

  // PiLight's or LightBurn's keyboard shortcuts: the menu's keys follow (the canvas reads the preference itself)
  const lightburnKeys = usePrefs().lightburnKeys;
  useEffect(() => {
    // the tooltips read the menu's keys once it's built in this style
    if (inTauri)
      api.setShortcutStyle(lightburnKeys)
        .then(() => invoke<[string, string, string][]>("menu_shortcuts"))
        .then((l) => setState({ menuKeys: Object.fromEntries(l.map(([id, , a]) => [id, a])) }))
        .catch(() => {});
  }, [lightburnKeys]);

  // autosave unsaved work, as often as Preferences says (0 = off)
  const autosaveMin = usePrefs().autosaveMinutes;
  useEffect(() => {
    if (!inTauri || autosaveMin <= 0) return;
    const t = setInterval(autosaveTick, autosaveMin * 60_000);
    return () => clearInterval(t);
  }, [autosaveMin]);

  // variable text follows its values (serial / CSV row), including after undo
  const vars = doc.vars;
  const firstVars = useRef(true);
  useEffect(() => {
    if (firstVars.current) { firstVars.current = false; return; }
    refreshVariableText();
  }, [vars]);

  // pick the same machine next launch
  useEffect(() => {
    if (machine) rememberChoice(machine.id);
  }, [machine?.id]);

  // keep the estimate fresh (debounced)
  useEffect(() => {
    if (!machine) return;
    if (outFor === doc) return;
    const t = setTimeout(() => generateNow(), 600);
    return () => clearTimeout(t);
  }, [doc, machine]);

  // window title: PiLight and its version (the user, 2026-12-08); each tab says its file and laser (laser tabs, 2026-12-07)
  useEffect(() => {
    document.title = "PiLight";
    if (!inTauri) return;
    import("@tauri-apps/api/app")
      .then((a) => a.getVersion())
      .then((v) => {
        const title = v ? `PiLight ${v}` : "PiLight";
        document.title = title;
        return getCurrentWindow().setTitle(title);
      })
      .catch(() => {});
  }, []);

  if (!inTauri) {
    return <div className="no-tauri">PiLight runs as a desktop app. Start it with <code>npm run app</code>.</div>;
  }

  return (
    <div className="app">
      {/* the logo leads the first toolbar row (it doesn't move) */}
      <Toolbars lead={<div className="brand brand-click" title={t("About PiLight")} onClick={() => setState({ aboutOpen: true })}><span className="brand-pi">Pi</span><span className="brand-light">Light</span></div>} />

      <div className="body">
        {view === "design" && (
          <aside className="toolrail">
            <ToolGroupButton ids={["select", "pan"]} />
            <ShapesButton />
            <ToolGroupButton ids={["pen", "line"]} />
            {TOOLS.filter((t) => !GROUPED.includes(t.id)).map((t) => (
              <button key={t.id} className={tool === t.id ? "on" : ""} title={tipKey(t.label, toolKeyLabel(t.id, lightburnKeys))} onClick={() => setState({ tool: t.id })}>
                {t.icon}
              </button>
            ))}
            <ArrayButton />
            <AppsButton />
            <div className="rail-sep" />
            <RadiusSpinner />
            <SidesSpinner />
          </aside>
        )}
        {/* a tab per laser: the work area and the right-hand panels are the tab's; the toolbars and the tool rail
            act on the tab in front */}
        <div className="tabbed">
          <LaserTabs />
          <div className="tab-body">
            <main className="main">
              {view === "design" && <DesignCanvas />}
              {view === "gcode" && <GcodeView />}
            </main>
            <DockSidebar />
          </div>
        </div>
      </div>
      <FloatingPanes />
      <BoxMaker />
      <BarcodeDialog />
      <MachineDialog />
      <SetupChecklist />
      <MaterialTestDialog />
      <OffsetDialog />
      <ArtLibrary />
      <ImageAdjustDialog />
      <EditItemDialog />
      <LaserTestWizard />
      <ShortcutsDialog />
      <PreferencesDialog />
      <AboutDialog />
      <UpdateDialog />
      <AddLaserWizard />
      <LaserDeviceEditorWindow />
      <LaserDevicesWindow />
      <DeviceOnlineWindow />
      <PairingPrompt />
      <ThemeEditor />
      <GettingStarted />
      <AssistantHelp />
      <FeedbackDialog />
      <MaterialLibrary />
      <CalibrateDialog />
      {/* over the Calibrate dialog: its Camera tab and the X1's line-up open this */}
      <CameraAlign />
      <HeadCamera />
      <PdfPagePicker />
      {toast && <div className={`toast ${toast.kind}`} onClick={() => setState({ toast: null })}>{toast.text}</div>}
    </div>
  );
}

/** Corner radius: applies to selected shapes, and to new rectangles, polygons, stars and closed lines. */
function RadiusSpinner() {
  const tool = useStore((s) => s.tool);
  const r = useStore((s) => s.cornerRadius);
  const sel = useStore((s) => s.selection);
  const items = useStore((s) => s.doc.items);
  const picked = items.filter((i) => sel.includes(i.id));
  const roundable = picked.filter(canRound);
  // the selection's own radius: with Select / Edit nodes, and also right after drawing (the drawing tool stays on and
  // the new shape is selected: the user, 2026-12-10, Radius did nothing to it until it was selected again)
  const editingSelection = picked.length > 0 && (tool === "select" || tool === "node" || roundable.length > 0);
  const libShape = useStore((s) => s.libShape);
  const drawsRoundable = ["rect", "polygon", "star", "line"].includes(tool) || (tool === "shape" && !!libInfo(libShape)?.roundable);
  const disabled = editingSelection ? !roundable.length : !drawsRoundable && tool !== "select";
  const value = editingSelection && roundable.length ? radiusOf(roundable[0]) : r;
  const title = editingSelection
    ? roundable.length
      ? t("Corner radius of the {n} selected shape(s), mm", { n: roundable.length })
      : t("Circles, open lines, text and bitmaps can't take a corner radius")
    : t("Corner radius for new rectangles, polygons, stars and closed line shapes, mm");
  return (
    <RailSpinner
      label={t("Radius")}
      unit="mm"
      title={title}
      value={value}
      step={0.5}
      min={0}
      max={500}
      disabled={disabled}
      onChange={(v) => {
        setState({ cornerRadius: v });
        if (editingSelection) setCornerRadius(v);
      }}
    />
  );
}

/** The rail's count box: polygon sides, star points, gear teeth, scallops, spiral turns. For the shape being drawn
 *  and for the selected shapes, all alike (the user, 2026-12-10: a star's points, then a gear's teeth, couldn't be
 *  changed once drawn). Hidden when neither has a count. */
const COUNT_LABEL: Record<string, string> = { polygon: t("Sides"), star: t("Pts"), gear: t("Teeth"), scallop: t("Scallops"), spiral: t("Turns") };
function SidesSpinner() {
  const tool = useStore((s) => s.tool);
  const polygonSides = useStore((s) => s.polygonSides);
  const libShape = useStore((s) => s.libShape);
  const libSides = useStore((s) => s.libSides);
  const sel = useStore((s) => s.selection);
  const items = useStore((s) => s.doc.items);
  const picked = sidedShapes(items.filter((i) => sel.includes(i.id)));
  // the type the drawing tool makes, when it has a count
  const drawType = tool === "polygon" || tool === "star" ? tool : tool === "shape" && hasCount(libShape) ? libShape : null;
  // with a drawing tool on, the selection is usually the shape just drawn: change it too; with Select / Edit nodes,
  // any selected shape with a count
  const editing = picked.length > 0 && (drawType ? picked.some((i) => i.shape!.type === drawType) : tool === "select" || tool === "node");
  if (!drawType && !editing) return null;
  const type = editing ? picked[0].shape!.type : drawType!;
  const same = !editing || picked.every((i) => i.shape!.type === type);
  // polygonSides holds a star's points + 1 (how new stars are made)
  const newCount = (k: string) =>
    k === "polygon" ? polygonSides : k === "star" ? Math.max(3, polygonSides - 1) : libSides[k as keyof typeof libSides] ?? libInfo(k)?.sides ?? 3;
  const value = editing ? picked[0].shape!.sides : newCount(type);
  const { min, max } = countRange(type);
  return (
    <RailSpinner
      label={same ? COUNT_LABEL[type] ?? t("Count") : t("Count")}
      title={editing ? t("Number of sides, points or teeth of the selected shapes") : t("Number of sides, points or teeth for new shapes")}
      value={value}
      step={1}
      min={min}
      max={max}
      integer
      onChange={(v) => {
        if (editing) setShapeSides(v);
        if (drawType === "polygon" || drawType === "star") setState({ polygonSides: drawType === "star" ? v + 1 : v });
        else if (drawType) setState({ libSides: { ...libSides, [drawType]: v } });
      }}
    />
  );
}

/** "Rectangle (R)", or just the name when the tool has no key */
const tipKey = (label: string, key: string) => (key ? t("{label} ({key})", { label, key }) : label);

type ShapeTool = "rect" | "ellipse" | "polygon" | "star";
const BASIC_SHAPES: { tool: ShapeTool; name: string; d: string }[] = [
  { tool: "rect", name: t("Rectangle"), d: "M4 6.5h16v11H4z" },
  { tool: "ellipse", name: t("Ellipse"), d: "M3 12a9 7 0 1 0 18 0a9 7 0 1 0 -18 0z" },
  { tool: "polygon", name: t("Polygon"), d: "M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9z" },
  { tool: "star", name: t("Star"), d: "M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z" },
];
const isShapeTool = (t: Tool) => t === "shape" || BASIC_SHAPES.some((b) => b.tool === t);
const svgIcon = (d: string, size = 20) => (
  <svg width={size} height={size} viewBox="0 0 24 24"><path d={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" fillRule="evenodd" /></svg>
);

/**
 * Shapes: one toolbar button standing for the current shape (rectangle to
 * start with). Click it to draw that shape; click again for the flyout with
 * the basic shapes first, then the shape library.
 */
function ShapesButton() {
  const tool = useStore((s) => s.tool);
  const lightburnTips = usePrefs().lightburnKeys;
  const lib = useStore((s) => s.libShape);
  const [last, setLast] = useState<ShapeTool | "shape">("rect");
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // the button follows whichever shape was picked last (also by keyboard: R, E, P, S)
  useEffect(() => {
    if (isShapeTool(tool)) setLast(tool as ShapeTool | "shape");
  }, [tool]);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", esc); };
  }, [open]);
  const libIcon = (t: (typeof LIBRARY)[number]["type"], size = 20) => svgIcon(iconPath(t), size);
  const basic = BASIC_SHAPES.find((b) => b.tool === last);
  const active = isShapeTool(tool);
  const name = basic ? basic.name : libInfo(lib)?.name ?? t("Shape");
  const pick = (patch: Partial<{ tool: Tool; libShape: string }>) => {
    setState(patch as never);
    setOpen(false);
  };
  return (
    <div className="shapes-btn" ref={ref}>
      <button
        className={active ? "on" : ""}
        title={active ? t("{name} — click for more shapes", { name }) : t("{name} (click again for more shapes)", { name })}
        onClick={() => (active ? setOpen(!open) : setState({ tool: last }))}
      >
        {basic ? svgIcon(basic.d) : libIcon(lib)}
        <span className="corner-tick" onClick={(e) => { e.stopPropagation(); setOpen(!open); }} />
      </button>
      {open && (
        <div className="shapes-pop" title={t("Drag on the canvas to draw · Shift keeps it 1:1")}>
          <div className="shapes-grid">
            {BASIC_SHAPES.map((b) => (
              <button key={b.tool} className={tool === b.tool ? "on" : ""} title={tipKey(b.name, toolKeyLabel(b.tool, lightburnTips))} onClick={() => pick({ tool: b.tool })}>
                {svgIcon(b.d, 24)}
              </button>
            ))}
          </div>
          <div className="shapes-sep" />
          <div className="shapes-grid">
            {LIBRARY.map((l) => (
              <button
                key={l.type}
                className={tool === "shape" && l.type === lib ? "on" : ""}
                title={l.roundable ? t("{name} — corners can be rounded", { name: l.name }) : l.name}
                onClick={() => pick({ libShape: l.type, tool: "shape" })}
              >
                {libIcon(l.type, 24)}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// Tools that share a rail button, a flyout like Shapes (the user, 2026-12-10): Select / Pan at the top, then Shapes,
// then Pen / Line above Edit nodes. The button shows whichever of its tools was picked last; click it again (or its
// corner) for the others.
const GROUPED: Tool[] = ["select", "pan", "pen", "line"];
function ToolGroupButton({ ids }: { ids: Tool[] }) {
  const tool = useStore((s) => s.tool);
  const lightburnKeys = usePrefs().lightburnKeys;
  const { open, setOpen, ref } = useFlyout();
  const [last, setLast] = useState<Tool>(ids[0]);
  // the button follows the tool of its group picked last (also by keyboard)
  useEffect(() => {
    if (ids.includes(tool)) setLast(tool);
  }, [tool, ids]);
  const items = ids.map((id) => TOOLS.find((x) => x.id === id)!);
  const cur = items.find((x) => x.id === last) ?? items[0];
  const active = ids.includes(tool);
  const tip = (x: (typeof items)[number]) => tipKey(x.label, toolKeyLabel(x.id, lightburnKeys));
  return (
    <div className="shapes-btn" ref={ref}>
      <button
        className={active ? "on" : ""}
        title={active ? t("{name} — click for more", { name: tip(cur) }) : tip(cur)}
        onClick={() => (active ? setOpen(!open) : setState({ tool: last }))}
      >
        {cur.icon}
        <span className="corner-tick" onClick={(e) => { e.stopPropagation(); setOpen(!open); }} />
      </button>
      {open && (
        <div className="shapes-pop pointer-pop">
          <div className="shapes-grid">
            {items.map((x) => (
              <button key={x.id} className={tool === x.id ? "on" : ""} title={tip(x)} onClick={() => { setState({ tool: x.id }); setOpen(false); }}>
                {x.icon}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** A small reusable flyout: closes on outside click or Escape. */
function useFlyout() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", close); window.removeEventListener("keydown", esc); };
  }, [open]);
  return { open, setOpen, ref };
}

const strokeIcon = (body: ReactNode, size = 24) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round">{body}</svg>
);
const APPS: { name: string; title: string; open: () => void; icon: ReactNode }[] = [
  {
    name: "barcode",
    title: t("QR code / barcode — make a scannable code from text or a link"),
    open: () => setState({ barcodeOpen: true }),
    icon: <MenuIcon id="tools.barcode" size={24} />,
  },
  {
    name: "boxMaker",
    title: t("Box Maker — boxes with finger joints, tabs & slots"),
    open: () => setState({ boxMakerOpen: true }),
    icon: <MenuIcon id="tools.boxMaker" size={24} />,
  },
  {
    name: "artLibrary",
    title: t("My art library — saved designs to reuse"),
    open: () => setState({ artLibraryOpen: true }),
    icon: <MenuIcon id="tools.artLibrary" size={24} />,
  },
];

/** Apps: the built-in generators and libraries, in one flyout. */
function AppsButton() {
  const { open, setOpen, ref } = useFlyout();
  return (
    <div className="shapes-btn" ref={ref}>
      <button className={open ? "on" : ""} title={t("Apps — QR code / barcode, Box Maker, Art library")} onClick={() => setOpen(!open)}>
        {strokeIcon(<path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z" />, 20)}
        <span className="corner-tick" />
      </button>
      {open && (
        <div className="shapes-pop apps-pop">
          <div className="shapes-grid">
            {APPS.map((a) => (
              <button key={a.name} title={a.title} onClick={() => { setOpen(false); a.open(); }}>
                {a.icon}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
