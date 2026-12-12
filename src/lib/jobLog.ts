// Job history: every job sent to a laser, with its estimate, how long it
// really took and how it ended. Kept in jobs.json in the app data folder
// (the most recent 500).
import { invoke } from "@tauri-apps/api/core";
import type { Progress } from "./types";
import { tabLocal } from "./store";

export type JobResult = "running" | "finished" | "stopped" | "errors" | "unknown";

export interface JobRecord {
  id: string;
  /** ms since 1970 */
  startedAt: number;
  project: string;
  machine: string;
  connection: string;
  layers: string[];
  estimateS: number;
  actualS: number | null;
  cutMm: number;
  result: JobResult;
  errors: number;
}

const KEEP = 500;
let jobs: JobRecord[] = [];
let listeners = new Set<() => void>();
let current: string | null = null;
let stopping = false;
let sawRunning = false;
let seq = 0;

// each laser tab has its own job running (or not)
tabLocal({
  save: () => ({ current, stopping, sawRunning }),
  load: (v) => {
    current = v?.current ?? null;
    stopping = v?.stopping ?? false;
    sawRunning = v?.sawRunning ?? false;
  },
});

export const jobList = () => jobs;
const endListeners = new Set<(r: JobResult) => void>();
/** Called once when a run ends (finished / stopped / errors). */
export function onJobEnd(f: (r: JobResult) => void) {
  endListeners.add(f);
  return () => void endListeners.delete(f);
}
export function onJobs(f: () => void) {
  listeners.add(f);
  return () => void listeners.delete(f);
}
function changed() {
  listeners.forEach((f) => f());
  invoke("appdata_save", { name: "jobs.json", json: JSON.stringify({ jobs }) }).catch(() => {});
}

export async function loadJobs() {
  try {
    const raw = await invoke<string>("appdata_load", { name: "jobs.json" });
    const v = raw.trim() ? JSON.parse(raw) : {};
    // a job still "running" from last time never reported back
    jobs = (Array.isArray(v.jobs) ? v.jobs : []).map((j: JobRecord) => (j.result === "running" ? { ...j, result: "unknown" } : j));
  } catch {
    jobs = [];
  }
  listeners.forEach((f) => f());
}

export function jobStarted(r: Omit<JobRecord, "id" | "startedAt" | "actualS" | "result" | "errors">) {
  const rec: JobRecord = { ...r, id: `j${Date.now().toString(36)}-${(seq++).toString(36)}`, startedAt: Date.now(), actualS: null, result: "running", errors: 0 };
  current = rec.id;
  stopping = false;
  sawRunning = false;
  jobs = [rec, ...jobs].slice(0, KEEP);
  changed();
}

/** The user pressed Stop: the run ending next is "stopped", not "finished". */
export function jobStopping() {
  if (current) stopping = true;
}

/** Progress from the controller; the running → done edge closes the record. */
export function jobProgress(p: Progress) {
  if (!current) return;
  if (p.running) {
    sawRunning = true;
    return;
  }
  if (!sawRunning) return; // a leftover "idle" report from before this job began
  const id = current;
  current = null;
  const result: JobResult = stopping || p.acked < p.total ? "stopped" : p.errors ? "errors" : "finished";
  jobs = jobs.map((j) => (j.id === id ? { ...j, actualS: p.elapsedS, result, errors: p.errors } : j));
  stopping = false;
  changed();
  endListeners.forEach((f) => f(result));
}

/** The connection closed with a job on: it ended here, as "stopped" (PiLight was sending it) or "unknown" (the laser
 *  has the whole job and may carry on). Without this the record stayed open, and the next frame's end closed it. */
export function jobLost(result: "stopped" | "unknown") {
  if (!current) return;
  const id = current;
  current = null;
  stopping = false;
  jobs = jobs.map((j) => (j.id === id ? { ...j, result } : j));
  changed();
  endListeners.forEach((f) => f(result));
}

export function clearJobs() {
  jobs = [];
  current = null;
  changed();
}

const csvCell = (v: string | number | null) => {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function jobsCsv(list: JobRecord[]): string {
  const head = ["Started", "Project", "Machine", "Connection", "Layers", "Estimated (s)", "Actual (s)", "Burn length (m)", "Result", "Errors"];
  const rows = list.map((j) => [
    new Date(j.startedAt).toISOString(),
    j.project,
    j.machine,
    j.connection,
    j.layers.join("; "),
    Math.round(j.estimateS),
    j.actualS == null ? null : Math.round(j.actualS),
    (j.cutMm / 1000).toFixed(2),
    j.result,
    j.errors,
  ]);
  return [head, ...rows].map((r) => r.map(csvCell).join(",")).join("\n") + "\n";
}
