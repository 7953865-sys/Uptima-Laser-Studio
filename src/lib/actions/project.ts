// Projects: new, open, save, autosave and recovery.
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { open, save, ask } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { syncLanguageMenu, t } from "../i18n";
import { getPrefs, setPrefs } from "../prefs";
import { defaultDoc, getState, holdTab, makeLayer, resetHistory, setState, toast, allPages, newPageId, setPages } from "../store";
import { tabForOpening, tabLabels } from "../tabs";
import type { Doc, ImageItem } from "../types";
import { cacheImage, imageCache } from "./importing";
import { isLightBurnFile, openLightBurn } from "./lightburn";

// ---------------------------------------------------------------- project

interface ProjectFile {
  /** "SME-Burn" in projects saved before the app was renamed */
  app: "PiLight" | "SME-Burn";
  version: 1;
  machineId?: string;
  /** the page that was open (older readers only know this one) */
  doc: Doc;
  /** every workspace page, in order (missing in projects from before pages) */
  pages?: { id: string; name: string; doc: Doc }[];
  /** id of the page that was open */
  page?: string;
  images: Record<string, string>;
}

export async function newProject() {
  if (getState().dirty && !(await ask("Discard unsaved changes?", { title: "New Project", kind: "warning" }))) return;
  const doc = defaultDoc();
  resetHistory();
  clearAutosave();
  setPages([{ id: newPageId(), name: "Page 1", doc }], "");
  setState({ projectPath: null, dirty: false });
}

export async function saveProject(as = false) {
  let path = getState().projectPath;
  if (!path || as) {
    path = await save({ filters: [{ name: "PiLight Project", extensions: ["pilight"] }], defaultPath: "Untitled.pilight" });
    if (!path) return;
  }
  await api.writeText(path, JSON.stringify(projectFile()));
  setState({ projectPath: path, dirty: false });
  clearAutosave();
  toast(`Saved ${path.split(/[\\/]/).pop()}`);
}

/** The current design as a project file (images embedded). */
function projectFile(): ProjectFile {
  const s = getState();
  const pages = allPages();
  // pictures used on any page
  const used = new Set(pages.flatMap((p) => p.doc.items).filter((i): i is ImageItem => i.kind === "image").map((i) => i.imageId));
  const images: Record<string, string> = {};
  for (const id of used) {
    const c = imageCache.get(id);
    if (c) images[id] = c.dataUrl;
  }
  return { app: "PiLight", version: 1, machineId: s.machine?.id, doc: s.doc, pages, page: s.pageId, images };
}

/** Put a project file into the editor. */
async function loadProjectFile(f: ProjectFile, path: string | null, dirty: boolean) {
  if (f.app !== "PiLight" && f.app !== "SME-Burn") throw new Error("Not a PiLight project");
  // projects saved before a setting existed get its default
  const fix = (d: Doc): Doc => ({ ...d, layers: d.layers.map((l, i) => makeLayer(i, l)) });
  const pages = f.pages?.length
    ? f.pages.map((p, i) => ({ id: p.id || newPageId(), name: p.name || `Page ${i + 1}`, doc: fix(p.doc) }))
    : [{ id: newPageId(), name: "Page 1", doc: fix(f.doc) }];
  for (const [id, url] of Object.entries(f.images)) {
    await api.importImage(url, id);
    await cacheImage(id, url);
  }
  const m = getState().machines.find((x) => x.id === f.machineId);
  resetHistory();
  setPages(pages, f.page ?? "");
  setState({ projectPath: path, dirty, ...(m ? { machine: m } : {}) });
}

// ---------------------------------------------------------------- autosave / recovery

const AUTOSAVE = "autosave.pilight";
let lastAutosave = "";

/** Called every 30 s: keep a copy of unsaved work in the app's data folder. */
export async function autosaveTick() {
  const s = getState();
  if (!s.dirty || !allPages().some((p) => p.doc.items.length)) return;
  const json = JSON.stringify({ ...projectFile(), savedAt: Date.now(), projectPath: s.projectPath });
  if (json === lastAutosave) return;
  try {
    await invoke("appdata_save", { name: AUTOSAVE, json });
    lastAutosave = json;
  } catch {
    /* try again next time */
  }
}

/** The work is safe in a real file (or deliberately thrown away): forget the autosave. */
export function clearAutosave() {
  lastAutosave = "";
  invoke("appdata_save", { name: AUTOSAVE, json: "" }).catch(() => {});
}

/**
 * Quit / close the window: with unsaved changes, ask first. Leaving without
 * saving forgets the autosave too, so there's no recovery prompt next time.
 */
export async function requestClose() {
  // every laser tab counts: a job running in any, unsaved work in any
  const labels = tabLabels();
  const running = labels.filter((l) => l.running);
  if (running.length) {
    const go = await ask(
      running.length === 1
        ? t("A job is running on {laser}. Closing PiLight stops watching it. Close anyway?", { laser: running[0].laser || running[0].file })
        : t("{n} jobs are running. Closing PiLight stops watching them. Close anyway?", { n: running.length }),
      { title: t("Jobs running"), kind: "warning", okLabel: t("Close anyway"), cancelLabel: t("Keep PiLight open") },
    );
    if (!go) return;
  }
  const unsaved = labels.filter((l) => l.dirty);
  if (unsaved.length) {
    const leave = await ask(
      unsaved.length === 1 && labels.length === 1
        ? t("You have unsaved changes. Close without saving them?")
        : t("Unsaved changes in: {tabs}. Close without saving them?", { tabs: unsaved.map((l) => l.file).join(", ") }),
      {
        title: t("Unsaved changes"),
        kind: "warning",
        okLabel: t("Close without saving"),
        cancelLabel: t("Keep editing"),
      },
    );
    if (!leave) return;
  }
  await invoke("appdata_save", { name: AUTOSAVE, json: "" }).catch(() => {});
  await getCurrentWindow().destroy();
}

/** Restart PiLight (a new language shows from the start), asking first if there's unsaved work. */
export async function requestRestart() {
  if (getState().dirty && getState().doc.items.length) {
    const go = await ask(t("You have unsaved changes. Restart without saving them?"), {
      title: t("Unsaved changes"),
      kind: "warning",
      okLabel: t("Restart without saving"),
      cancelLabel: t("Keep editing"),
    });
    if (!go) return;
  }
  await invoke("appdata_save", { name: AUTOSAVE, json: "" }).catch(() => {});
  await invoke("restart_app");
}

/** Use another interface language: remembered, ticked in the 🌐 menu, and shown after a restart. */
export async function chooseLanguage(code: string) {
  const old = getPrefs().language;
  if (code === old) return;
  setPrefs({ ...getPrefs(), language: code });
  syncLanguageMenu(code);
  const now = await ask(t("PiLight shows the new language when it starts again."), {
    title: t("Language"),
    okLabel: t("Restart now"),
    cancelLabel: t("Later"),
  });
  if (now) requestRestart();
}

/** On launch: offer back anything that wasn't saved last time. */
export async function offerRecovery() {
  let raw = "";
  try {
    raw = await invoke<string>("appdata_load", { name: AUTOSAVE });
  } catch {
    return;
  }
  if (!raw.trim()) return;
  try {
    const f = JSON.parse(raw) as ProjectFile & { savedAt?: number; projectPath?: string | null };
    const when = f.savedAt ? new Date(f.savedAt).toLocaleString() : "earlier";
    const name = f.projectPath ? f.projectPath.split(/[\\/]/).pop() : "an untitled design";
    const yes = await ask(`PiLight closed with unsaved changes to ${name} (autosaved ${when}). Recover them?`, {
      title: "Recover unsaved work",
      kind: "warning",
      okLabel: "Recover",
      cancelLabel: "Discard",
    });
    if (yes) {
      await loadProjectFile(f, f.projectPath ?? null, true);
      toast("Recovered — save it to keep it.");
    } else {
      clearAutosave();
    }
  } catch (e) {
    toast(`The autosave couldn't be read (${e}) — it has been set aside.`, "error");
    clearAutosave();
  }
}

export async function openProject() {
  // .smeb: projects saved before the app was renamed
  const path = await open({
    filters: [
      { name: "PiLight or LightBurn Project", extensions: ["pilight", "smeb", "lbrn2", "lbrn"] },
      { name: "PiLight Project", extensions: ["pilight", "smeb"] },
      { name: "LightBurn Project", extensions: ["lbrn2", "lbrn"] },
    ],
  });
  if (!path || Array.isArray(path)) return;
  // into the tab in front if it's empty, else a new tab (laser tabs); held in front while it loads
  if (!tabForOpening()) return toast(t("Wait until the job has gone to the laser, then open the project."), "info");
  await holdTab(async () => {
    if (isLightBurnFile(path)) return openLightBurn(path);
    try {
      await loadProjectFile(JSON.parse(await api.readText(path)) as ProjectFile, path, false);
      clearAutosave();
    } catch (e) {
      toast(`Could not open project: ${e}`, "error");
    }
  });
}
