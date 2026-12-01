// Variable text: serial numbers, dates and CSV merge fields inside text.
//
//   {n}          serial number            → 42
//   {n:4}        zero-padded to 4 digits  → 0042
//   {date}       today, YYYY-MM-DD        → 2026-11-29
//   {date:DD/MM/YY}  custom (YYYY YY MM DD) → 29/11/26
//   {time}       HH:MM                    → 14:05
//   {csv:Name}   the column "Name" of the current CSV row (or {csv:2}, 1-based)
//
// Unknown tokens are left as typed so mistakes are visible on the canvas.
// Pure functions only — no store access — so they can be tested in node.

export interface CsvData {
  name: string;
  headers: string[];
  rows: string[][];
}

export interface VarText {
  /** the serial number the next job uses */
  serial: number;
  step: number;
  /** 0-based index into csv.rows */
  row: number;
  csv: CsvData | null;
  /** move to the next serial / row each time a job is started */
  autoAdvance: boolean;
}

export const defaultVars = (): VarText => ({ serial: 1, step: 1, row: 0, csv: null, autoAdvance: true });

const TOKEN = /\{(n|date|time|csv)(?::([^}]*))?\}/g;

export const hasTokens = (s: string) => new RegExp(TOKEN.source).test(s);

const pad2 = (v: number) => String(v).padStart(2, "0");

function fmtDate(d: Date, f: string) {
  return f
    .replace(/YYYY/g, String(d.getFullYear()))
    .replace(/YY/g, pad2(d.getFullYear() % 100))
    .replace(/MM/g, pad2(d.getMonth() + 1))
    .replace(/DD/g, pad2(d.getDate()));
}

export function csvValue(csv: CsvData | null, row: number, key: string): string | null {
  if (!csv || !csv.rows.length) return null;
  const r = csv.rows[Math.min(Math.max(row, 0), csv.rows.length - 1)];
  let i = csv.headers.findIndex((h) => h.trim().toLowerCase() === key.trim().toLowerCase());
  if (i < 0 && /^\d+$/.test(key.trim())) i = parseInt(key, 10) - 1;
  if (i < 0 || i >= r.length) return null;
  return r[i];
}

export function expand(content: string, v: VarText, now: Date = new Date()): string {
  return content.replace(TOKEN, (whole, kind: string, arg: string | undefined) => {
    switch (kind) {
      case "n": {
        const w = arg ? parseInt(arg, 10) : 0;
        const n = Math.trunc(v.serial);
        const s = String(Math.abs(n)).padStart(isFinite(w) ? w : 0, "0");
        return n < 0 ? `-${s}` : s;
      }
      case "date":
        return fmtDate(now, arg || "YYYY-MM-DD");
      case "time":
        return `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
      case "csv":
        return (arg && csvValue(v.csv, v.row, arg)) ?? whole;
    }
    return whole;
  });
}

/** The next job's values. Returns null when the CSV has run out of rows. */
export function advance(v: VarText): VarText | null {
  const next = { ...v, serial: v.serial + v.step };
  if (v.csv) {
    if (v.row + 1 >= v.csv.rows.length) return null;
    next.row = v.row + 1;
  }
  return next;
}

/** RFC 4180-ish CSV: quoted fields, "" escapes, commas/newlines inside quotes, CRLF. */
export function parseCsv(text: string, name = "data.csv"): CsvData {
  const rows: string[][] = [];
  let row: string[] = [];
  let f = "";
  let q = false;
  const src = text.replace(/^﻿/, "");
  // tab-separated if the first line has tabs and no commas
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const sep = firstLine.includes("\t") && !firstLine.includes(",") ? "\t" : ",";
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          f += '"';
          i++;
        } else q = false;
      } else f += c;
    } else if (c === '"' && f === "") q = true;
    else if (c === sep) {
      row.push(f);
      f = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(f);
      f = "";
      rows.push(row);
      row = [];
    } else f += c;
  }
  if (f !== "" || row.length) {
    row.push(f);
    rows.push(row);
  }
  const clean = rows.filter((r) => r.some((x) => x.trim() !== ""));
  const headers = (clean.shift() ?? []).map((h) => h.trim());
  return { name, headers, rows: clean };
}
