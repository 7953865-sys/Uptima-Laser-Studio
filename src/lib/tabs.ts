// Laser tabs: what the tab bar does (CLAUDE.md "Connection numbers and several lasers at once"). The tabs' state is
// kept in store.ts (`addTab`, `switchTab`, `removeTab`, `inTab`); this adds what goes with it: a new tab's laser, a
// series' run that came due, and closing a tab's connection.
import { api } from "./api";
import { addTab, freshTab, getState, removeTab, switchTab, tabHeld, tabState, toast } from "./store";
import { resumeSeriesIfDue } from "./actions/production";

const BUSY = "Wait until the job has gone to the laser, then switch tabs.";

/** File ▸ New Tab: an empty design for the same laser as the tab in front, not connected (pick another laser in the
 *  Laser pane). */
export function newLaserTab(): string | null {
  const s = getState();
  const id = addTab(freshTab(s.machine, s.connKind, s.address));
  if (!id) toast(BUSY, "info");
  return id;
}

/** Bring a tab to the front. */
export function goToTab(id: string): boolean {
  if (!switchTab(id)) {
    if (tabHeld()) toast(BUSY, "info");
    return false;
  }
  resumeSeriesIfDue();
  return true;
}

/** Why tab `id` can't close now (a job running or on its way), or null. */
export function cantClose(id: string): string | null {
  const t = tabState(id);
  if (!t) return null;
  if (t.progress?.running || t.upload || t.framing) return "A job is running in this tab. Stop it first, then close the tab.";
  return null;
}

/** Close tab `id` (not the last one): its laser is disconnected. The caller asks about unsaved work first. */
export async function closeLaserTab(id: string): Promise<boolean> {
  const why = cantClose(id);
  if (why) {
    toast(why, "error");
    return false;
  }
  const session = tabState(id)?.session ?? 0;
  const connected = !!tabState(id)?.connected;
  if (!removeTab(id)) return false;
  if (connected && session) await api.disconnect(session).catch(() => {});
  return true;
}

/** Each tab's label: its file (or "Untitled"), its laser, connected / running / % done, unsaved. */
export interface TabLabel {
  id: string;
  file: string;
  laser: string;
  connected: boolean;
  running: boolean;
  /** 0–100 while running */
  pct: number;
  dirty: boolean;
}

export function tabLabels(): TabLabel[] {
  return getState().tabs.map((id) => {
    const t = tabState(id)!;
    const p = t.progress;
    return {
      id,
      file: t.projectPath ? t.projectPath.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, "") : "Untitled",
      laser: t.machine?.name ?? "",
      connected: t.connected,
      running: !!p?.running,
      pct: p?.running && p.total ? Math.round((100 * p.acked) / p.total) : 0,
      dirty: t.dirty,
    };
  });
}

