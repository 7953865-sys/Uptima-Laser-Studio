// Icon sets (Preferences ▸ General ▸ Icons): a folder of SVG files, one per icon, named by the icon's id
// (`file.save.svg`), in the app's icons folder. A set may hold only some icons: the rest are PiLight's own.
// PiLight's own icons (icons.json) can be drawn thin, regular or bold. The native menus get the same icons
// (`set_menu_icons`, src-tauri/src/icons.rs). See docs/THEMES.md.
import { useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import ICONS from "./icons.json";

export type IconSpec = { d?: string; fill?: string; dash?: string; svg?: string; box?: number; w?: number };
/** PiLight's own icons, by id. */
export const ICON_SPECS = ICONS as Record<string, IconSpec>;

export type IconWeight = "thin" | "regular" | "bold";
export const WEIGHTS: Record<IconWeight, number> = { thin: 0.7, regular: 1, bold: 1.4 };

/** An icon from a set, cleaned up to draw inside the app: its view box and inner markup. */
export type SetIcon = { viewBox: string; body: string };

type State = { name: string; icons: Record<string, SetIcon>; weight: number; problems: string[]; seq: number };
let state: State = { name: "", icons: {}, weight: 1, problems: [], seq: 0 };
let sets: string[] = [];
const subs = new Set<() => void>();
const emit = () => {
  state = { ...state, seq: state.seq + 1 };
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};

/** The icon set in use and the line weight (redraws when either changes). */
export const useIconState = () => useSyncExternalStore(subscribe, () => state);
/** The set folders found when the icons were last read. */
export const iconSetNames = () => sets;

const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Read the list of sets again. */
export async function loadIconSetNames() {
  if (!inTauri) return;
  try {
    sets = await invoke<string[]>("icon_sets_list");
  } catch {
    sets = [];
  }
  emit();
}

/** Use an icon set ("" = PiLight's own) and line weight: read its files, then redraw the app and the menus. */
export async function applyIcons(name: string, weight: IconWeight) {
  const icons: Record<string, SetIcon> = {};
  const problems: string[] = [];
  if (name && inTauri) {
    try {
      const files = await invoke<[string, string][]>("icon_set_read", { name });
      for (const [id, text] of files) {
        const r = cleanSvg(text, `pi-${id.replace(/[^\w-]/g, "_")}`);
        if (typeof r === "string") problems.push(`${id}.svg: ${r}`);
        else icons[id] = r;
      }
    } catch (e) {
      problems.push(String(e));
    }
  }
  state = { ...state, name, icons, weight: WEIGHTS[weight] ?? 1, problems };
  emit();
  if (inTauri) {
    const menus: Record<string, string> = {};
    for (const [id, ic] of Object.entries(icons)) menus[id] = wholeSvg(ic);
    invoke("set_menu_icons", { icons: menus, weight: state.weight }).catch(() => {});
  }
}

const wholeSvg = (ic: SetIcon) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${ic.viewBox}">${ic.body}</svg>`;

/** Line widths in drawn markup times `k`. */
export const scaleWidths = (svg: string, k: number) =>
  k === 1 ? svg : svg.replace(/stroke-width="([\d.]+)"/g, (_, v) => `stroke-width="${+(parseFloat(v) * k).toFixed(3)}"`);

/** One of PiLight's own icons as an SVG file (a starting point for a set): text color as `currentColor`. */
export function builtinSvgFile(id: string): string | null {
  const ic = ICON_SPECS[id];
  if (!ic) return null;
  const n = ic.box ?? 24;
  const parts = [
    ic.d && `<path d="${ic.d}"/>`,
    ic.dash && `<path d="${ic.dash}" stroke-dasharray="2 2.5"/>`,
    ic.fill && `<path d="${ic.fill}" fill="currentColor" stroke="none"/>`,
    ic.svg?.replace(/var\(--panel\)/g, "white"),
  ].filter(Boolean);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${n}" height="${n}" viewBox="0 0 ${n} ${n}" fill="none" stroke="currentColor" stroke-width="${ic.w ?? 1.6}" stroke-linecap="round" stroke-linejoin="round">\n  ${parts.join("\n  ")}\n</svg>\n`;
}

/** The SVG file for an icon as it's drawn now (from the set in use, else PiLight's own). */
export function currentSvgFile(id: string): string | null {
  const ic = state.icons[id];
  return ic ? wholeSvg(ic) + "\n" : builtinSvgFile(id);
}

// ---------------------------------------------------------------- cleaning up a set's SVG files

const DROP = new Set(["script", "foreignobject", "iframe", "object", "embed", "audio", "video", "canvas", "a", "animate", "set", "animatemotion", "animatetransform", "title", "desc", "metadata"]);

/** An SVG file made safe and self-contained for drawing inside the app: no scripts, events or outside links;
 *  its ids and class names prefixed with `scope`, so styles and gradients of one icon can't reach another.
 *  Returns the problem as text if it isn't a usable SVG. */
export function cleanSvg(text: string, scope: string): SetIcon | string {
  const doc = new DOMParser().parseFromString(text, "image/svg+xml");
  const root = doc.documentElement;
  if (!root || root.nodeName.toLowerCase() !== "svg" || doc.getElementsByTagName("parsererror").length) return "not a readable SVG file";
  let viewBox = root.getAttribute("viewBox")?.trim() ?? "";
  if (!viewBox) {
    const w = parseFloat(root.getAttribute("width") ?? ""), h = parseFloat(root.getAttribute("height") ?? "");
    if (!(w > 0 && h > 0)) return "it has no viewBox or size";
    viewBox = `0 0 ${w} ${h}`;
  }
  const ids = new Map<string, string>();
  const all = [root, ...Array.from(root.getElementsByTagName("*"))];
  for (const el of all) {
    const id = el.getAttribute("id");
    if (id) ids.set(id, `${scope}-${id}`);
  }
  const fixRefs = (v: string) =>
    v.replace(/url\(\s*['"]?#([^'")\s]+)['"]?\s*\)/g, (_, id) => (ids.has(id) ? `url(#${ids.get(id)})` : "none"))
      .replace(/url\(\s*['"]?(?!#)[^)]*\)/g, "none");
  for (const el of all) {
    if (el !== root && DROP.has(el.nodeName.toLowerCase())) {
      el.remove();
      continue;
    }
    for (const a of Array.from(el.attributes)) {
      const n = a.name.toLowerCase();
      if (n.startsWith("on")) el.removeAttribute(a.name);
      else if (n === "href" || n === "xlink:href") {
        const v = a.value.trim();
        if (v.startsWith("#") && ids.has(v.slice(1))) el.setAttribute(a.name, `#${ids.get(v.slice(1))}`);
        else if (!(el.nodeName.toLowerCase() === "image" && /^data:image\/(png|jpe?g|gif|webp);/i.test(v))) el.removeAttribute(a.name);
      } else if (n === "id") el.setAttribute("id", ids.get(a.value) ?? a.value);
      else if (n === "class") el.setAttribute("class", a.value.split(/\s+/).filter(Boolean).map((c) => `${scope}-${c}`).join(" "));
      else if (a.value.includes("url(")) el.setAttribute(a.name, fixRefs(a.value));
    }
    if (el.nodeName.toLowerCase() === "style") {
      // only this icon's own classes and ids, and nothing loaded from elsewhere
      el.textContent = fixRefs(
        (el.textContent ?? "")
          .replace(/@import[^;]*;?/gi, "")
          .replace(/\.(-?[_a-zA-Z][\w-]*)/g, (m, c, i, s) => (/[\d]/.test(s[i - 1] ?? "") ? m : `.${scope}-${c}`))
          .replace(/#(-?[_a-zA-Z][\w-]*)(?=[^;{}]*\{)/g, (m, id) => (ids.has(id) ? `#${ids.get(id)}` : m)),
      );
    }
  }
  const body = Array.from(root.childNodes).map((n) => new XMLSerializer().serializeToString(n)).join("");
  // the root's own look (fill, stroke…) goes on a group round the rest
  const keep = Array.from(root.attributes).filter((a) => !/^(xmlns.*|version|width|height|viewbox|x|y|id|class|style|preserveaspectratio)$/i.test(a.name));
  const style = root.getAttribute("style");
  const cls = root.getAttribute("class");
  const attrs = [...keep.map((a) => `${a.name}="${a.value.replace(/"/g, "&quot;")}"`), style ? `style="${style.replace(/"/g, "&quot;")}"` : "", cls ? `class="${cls}"` : ""].filter(Boolean).join(" ");
  return { viewBox, body: attrs ? `<g ${attrs}>${body}</g>` : body };
}
