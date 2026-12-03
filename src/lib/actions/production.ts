// Production runs: variable text (serials, dates, CSV rows) and the run counter.
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { itemBox } from "../geom";
import { commit, getState, setState, toast } from "../store";
import { onJobEnd } from "../jobLog";
import { afterRun } from "../series";
import { advance, defaultVars, hasTokens, parseCsv, type VarText } from "../variableText";
import type { Doc, Item, Path, VectorItem } from "../types";
import { startJob } from "./laser";
import { barcodePaths, keepAnchor, textToPaths } from "./text";

// ---------------------------------------------------------------- production runs

/** Wire the series runner to job ends (call once at startup). */
export function initSeries() {
  return onJobEnd((r) => {
    const s = getState();
    const next = afterRun(s.series, r === "unknown" || r === "running" ? "stopped" : r, s.seriesCfg, Date.now());
    setState({ series: next });
    if (s.series.kind === "running" && next.kind === "idle" && r !== "finished") toast(`Series stopped after run ${s.series.run} of ${s.series.total}.`, "error");
    else if (s.series.kind === "running" && next.kind === "idle") toast(`Series done: ${s.series.total} runs.`);
    if (next.kind === "countdown") {
      setTimeout(() => {
        const c = getState().series;
        if (c.kind === "countdown" && c.at === next.at) startJob();
      }, Math.max(0, next.at - Date.now()));
    }
  });
}

/** Give up on the rest of a series (between runs). */
export function cancelSeries() {
  setState({ series: { kind: "idle" } });
}

// ---------------------------------------------------------------- variable text

const isVariable = (it: Item): it is VectorItem =>
  it.kind === "vector" && ((!!it.text && hasTokens(it.text.content)) || (!!it.barcode && hasTokens(it.barcode.data)));
export const hasVariableText = (doc: Doc = getState().doc) => doc.items.some(isVariable);

let refreshSeq = 0;
/**
 * Re-render every text item that uses tokens with the current values. The
 * text keeps its top-left corner where it was. No undo entry: this follows
 * the values, it isn't an edit.
 */
export async function refreshVariableText() {
  const seq = ++refreshSeq;
  const items = getState().doc.items.filter(isVariable);
  if (!items.length) return;
  const fresh = new Map<string, Path[]>();
  for (const it of items) {
    const b = itemBox(it);
    try {
      if (it.barcode) {
        fresh.set(it.id, await barcodePaths(it.barcode, b.minX, b.minY));
        continue;
      }
      fresh.set(it.id, keepAnchor(await textToPaths(it.text!, b.minX, b.minY), b, it.text!));
    } catch (e) {
      toast(String(e), "error");
    }
  }
  if (seq !== refreshSeq) return; // a newer refresh is on its way
  const doc = getState().doc;
  setState({ doc: { ...doc, items: doc.items.map((it) => (fresh.has(it.id) ? { ...(it as VectorItem), paths: fresh.get(it.id)! } : it)) }, dirty: true });
}

/** Change the serial number / CSV settings (undoable), then re-render. */
export async function setVars(patch: Partial<VarText>) {
  const doc = getState().doc;
  commit({ ...doc, vars: { ...(doc.vars ?? defaultVars()), ...patch } });
  // the App re-renders the text when doc.vars changes (also after undo / redo)
}

export async function loadCsv() {
  const path = await open({ filters: [{ name: "CSV / tab-separated", extensions: ["csv", "tsv", "txt"] }] });
  if (!path || Array.isArray(path)) return;
  try {
    const csv = parseCsv(await api.readText(path), path.split(/[\\/]/).pop() ?? "data.csv");
    if (!csv.rows.length) return toast("That file has a header row but no data rows.", "error");
    await setVars({ csv, row: 0 });
    toast(`Loaded ${csv.rows.length} rows · columns: ${csv.headers.join(", ")}`);
  } catch (e) {
    toast(`Could not read the CSV: ${e}`, "error");
  }
}

/** After a job is sent: move to the next serial number / CSV row. */
export async function advanceVars() {
  const doc = getState().doc;
  if (!hasVariableText(doc)) return;
  const v = doc.vars ?? defaultVars();
  if (!v.autoAdvance) return;
  const next = advance(v);
  if (!next) return toast("That was the last CSV row — variable text stays on it.");
  setState({ doc: { ...doc, vars: next }, dirty: true });
}
