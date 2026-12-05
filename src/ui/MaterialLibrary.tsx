import { useMemo, useState } from "react";
import { ask, open, save } from "@tauri-apps/plugin-dialog";
import { api } from "../lib/api";
import { getState, setState, toast, useStore } from "../lib/store";
import { DEFAULT_SETTINGS, entryId, entryLabel, exportJson, importJson, importLightBurn, isFavorite, summary, thicknessLabel, typeAndName, type MaterialEntry } from "../lib/library";
import { addEntries, applyEntry, deleteEntry, duplicateEntry, toggleFavorite, updateEntry } from "../lib/libraryActions";
import type { Dither } from "../lib/types";
import { MODE_CHOICES, modeChoice, modePatch, type ModeChoice } from "../lib/layerMode";
import { Num, Segmented, Select, Toggle, useSpeedUnit, PopSelect } from "./fields";

const ORDER = MODE_CHOICES.map(([c]) => c);

type Scope = "machine" | "all";

export function MaterialLibrary() {
  const openState = useStore((s) => s.libraryOpen);
  const entries = useStore((s) => s.library.entries);
  const units = useStore((s) => s.units);
  const su = useSpeedUnit();
  const machine = useStore((s) => s.machine);
  const activeLayer = useStore((s) => s.doc.layers.find((l) => l.id === s.activeLayerId));
  const [scope, setScope] = useState<Scope>("machine");
  const [q, setQ] = useState("");
  const [sel, setSel] = useState<string | null>(null);
  const [justAdded, setJustAdded] = useState<string | null>(null);
  const machines = useStore((s) => s.machines);

  const list = useMemo(() => {
    const src = scope === "machine" ? entries.filter((e) => !e.machineId || e.machineId === machine?.id) : entries;
    const needle = q.trim().toLowerCase();
    return src
      .filter((e) => !needle || `${e.material} ${typeAndName(e)} ${e.notes} ${e.machineName}`.toLowerCase().includes(needle))
      .sort((a, b) =>
        a.material.localeCompare(b.material) || ORDER.indexOf(modeChoice(a.settings)) - ORDER.indexOf(modeChoice(b.settings)) ||
        (a.thickness ?? 0) - (b.thickness ?? 0) || a.name.localeCompare(b.name));
  }, [entries, scope, q, machine]);
  /** The tree: material ▸ type (Score, Cut, Engrave, Image) ▸ settings. */
  const groups = useMemo(() => {
    const m = new Map<string, Map<ModeChoice, MaterialEntry[]>>();
    list.forEach((e) => {
      const byType = m.get(e.material) ?? new Map<ModeChoice, MaterialEntry[]>();
      const t = modeChoice(e.settings);
      byType.set(t, [...(byType.get(t) ?? []), e]);
      m.set(e.material, byType);
    });
    return [...m.entries()].map(([mat, byType]) => [mat, [...byType.entries()]] as const);
  }, [list]);
  /** Collapsed branches ("material" or "material\ttype"); a search shows everything. */
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const isOpen = (key: string) => !!q.trim() || !closed.has(key);
  const flip = (key: string) => setClosed((c) => { const n = new Set(c); if (n.has(key)) n.delete(key); else n.add(key); return n; });
  if (!openState) return null;
  const current = list.find((e) => e.id === sel) ?? null;
  const close = () => setState({ libraryOpen: false });

  const doImport = async () => {
    const path = await open({ filters: [{ name: "Material library", extensions: ["json", "clb"] }] });
    if (!path || Array.isArray(path)) return;
    try {
      const text = await api.readText(path);
      const isClb = path.toLowerCase().endsWith(".clb") || text.includes("<LightBurnLibrary");
      const res = isClb ? importLightBurn(text, getState().machine) : { entries: importJson(text), skipped: 0 };
      if (!res.entries.length) return toast("No usable settings found in that file.", "error");
      const where = isClb ? ` and tag them for ${getState().machine?.name}` : "";
      if (!(await ask(`Import ${res.entries.length} setting(s)${where}?${res.skipped ? ` (${res.skipped} skipped)` : ""}`, { title: "Import materials" }))) return;
      addEntries(res.entries);
      toast(`Imported ${res.entries.length} setting(s)${isClb ? " from LightBurn — marked untested; check speeds before use" : ""}.`);
    } catch (e) {
      toast(`Import failed: ${e}`, "error");
    }
  };

  const doExport = async () => {
    const out = list;
    if (!out.length) return toast("Nothing to export in this view.");
    const path = await save({ filters: [{ name: "PiLight materials", extensions: ["json"] }], defaultPath: "PiLight materials.json" });
    if (!path) return;
    await api.writeText(path, exportJson(out));
    toast(`Exported ${out.length} setting(s).`);
  };

  /** A blank setting for this laser, selected and ready to name. */
  const addNew = () => {
    const now = new Date().toISOString();
    const e: MaterialEntry = {
      id: entryId(), material: "New material", thickness: null, name: "",
      machineId: machine?.id ?? "", machineName: machine?.name ?? "",
      settings: { ...DEFAULT_SETTINGS }, notes: "", tested: false,
      favoriteFor: machine ? [machine.id] : [], source: "user", created: now, updated: now,
    };
    addEntries([e]);
    setClosed((c) => { const n = new Set(c); n.delete(e.material); n.delete(`${e.material}\tcut`); return n; });
    setQ("");
    setSel(e.id);
    setJustAdded(e.id);
  };

  const up = (patch: Partial<MaterialEntry>) => current && updateEntry(current.id, patch);
  const upS = (patch: Partial<MaterialEntry["settings"]>) => current && up({ settings: { ...current.settings, ...patch } });

  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal library">
        <header>
          <h2>Material Library</h2>
          <Segmented<Scope> value={scope} onChange={(s) => { setScope(s); setSel(null); }} options={[["machine", "This laser"], ["all", "All lasers"]]} />
          <button className="btn small primary" onClick={addNew} title="Add a material setting by hand">＋ New</button>
          <input className="lib-search" placeholder="Search materials…" value={q} onChange={(e) => setQ(e.target.value)} />
          <button className="btn small" onClick={doImport} title="PiLight JSON or LightBurn .clb">Import…</button>
          <button className="btn small" onClick={doExport}>Export…</button>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="lib-body">
          <div className="lib-list">
            {!groups.length && (
              <div className="muted-text lib-empty">
                {scope === "machine"
                  ? "No saved settings for this laser yet. Use “Save to library” on a layer after a good test cut, or import a LightBurn .clb."
                  : "Nothing here."}
              </div>
            )}
            {groups.map(([mat, types]) => (
              <div key={mat} className="lib-group">
                <button className="lib-mat" onClick={() => flip(mat)} aria-expanded={isOpen(mat)}>
                  <span className="lib-chev">{isOpen(mat) ? "▾" : "▸"}</span>{mat}
                  {!isOpen(mat) && <span className="lib-count">{types.reduce((n, [, es]) => n + es.length, 0)}</span>}
                </button>
                {isOpen(mat) && types.map(([t, es]) => {
                  const key = `${mat}\t${t}`;
                  return (
                    <div key={t} className="lib-branch">
                      <button className="lib-type" onClick={() => flip(key)} aria-expanded={isOpen(key)}>
                        <span className="lib-chev">{isOpen(key) ? "▾" : "▸"}</span>{MODE_CHOICES.find(([c]) => c === t)?.[1] ?? t}
                        <span className="lib-count">{es.length}</span>
                      </button>
                      {isOpen(key) && es.map((e) => (
                        <div key={e.id} role="button" className={`lib-row ${e.id === sel ? "on" : ""} ${isFavorite(e, machine?.id) ? "fav" : ""}`} onClick={() => setSel(e.id)} onDoubleClick={() => activeLayer && applyEntry(activeLayer.id, e)}>
                          <button
                            className="lib-star"
                            title={isFavorite(e, machine?.id) ? `Favorite on ${machine?.name}: click to remove it from the layer pulldown` : `Add to ${machine?.name ?? "this laser"}'s Favorite Materials`}
                            onClick={(ev) => { ev.stopPropagation(); toggleFavorite(e.id); }}
                            onDoubleClick={(ev) => ev.stopPropagation()}
                          >
                            {isFavorite(e, machine?.id) ? "★" : "☆"}
                          </button>
                          <span className="lib-op">
                            {[e.thickness != null ? thicknessLabel(e.thickness, units) : "", e.name].filter(Boolean).join(" · ") || "Any thickness"}
                            {e.tested && <em className="tested" title="Confirmed on a real cut">✓ tested</em>}
                          </span>
                          <span className="lib-sum">{summary(e.settings, units, su)}</span>
                          {scope === "all" && <span className="lib-mach">{e.machineName || "any laser"}</span>}
                        </div>
                      ))}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          <div className="lib-detail">
            {!current ? (
              <div className="muted-text">Select a setting to see or edit it. Double-click applies it to the active layer{activeLayer ? ` (“${activeLayer.name}”)` : ""}.</div>
            ) : (
              <>
                <div className="lib-title">
                  <button className={`lib-star ${isFavorite(current, machine?.id) ? "on" : ""}`} title="Favorite for this laser" onClick={() => toggleFavorite(current.id)}>{isFavorite(current, machine?.id) ? "★" : "☆"}</button>
                  {entryLabel(current, units)}
                </div>
                <div className="muted-text">
                  {current.source === "lightburn" ? " · imported from LightBurn" : current.source === "shared" ? " · came with a shared laser" : current.source === "import" ? " · imported" : ""}
                  {current.updated ? ` · updated ${new Date(current.updated).toLocaleDateString()}` : ""}
                </div>
                <fieldset className="lib-fields">
                  <div className="grid2">
                    <label className="field">
                      <span className="field-label">Laser</span>
                      <PopSelect
                        value={current.machineId}
                        onChange={(v) => {
                          const m = machines.find((x) => x.id === v);
                          up({ machineId: m?.id ?? "", machineName: m?.name ?? "" });
                        }}
                        hint="The laser these settings were tuned on (Any laser = they suit every laser)"
                        options={[
                          { value: "", label: "Any laser" },
                          ...[...machines].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" })).map((m) => ({ value: m.id, label: m.name })),
                          ...(current.machineId && !machines.some((m) => m.id === current.machineId) ? [{ value: current.machineId, label: current.machineName || "Unknown laser" }] : []),
                        ]}
                      />
                    </label>
                    <label className="field">
                      <span className="field-label">Material</span>
                      <input list="mat-names" value={current.material} autoFocus={current.id === justAdded} onFocus={(e) => current.id === justAdded && e.target.select()} onChange={(e) => up({ material: e.target.value })} placeholder="e.g. Birch plywood" />
                    </label>
                  </div>
                  <datalist id="mat-names">{[...new Set(entries.map((e) => e.material).filter(Boolean))].sort().map((n) => <option key={n} value={n} />)}</datalist>
                  <div className="grid2">
                    <Num label="Thickness" unit="mm" value={current.thickness ?? 0} min={0} step={0.5} onChange={(v) => up({ thickness: v > 0 ? v : null })} hint="0 = doesn't matter" />
                    <Select<ModeChoice>
                      label="Type"
                      value={modeChoice(current.settings)}
                      onChange={(c) => upS(modePatch(c))}
                      options={MODE_CHOICES.filter(([c]) => c !== "tool").map(([v, label]) => [v, label] as [ModeChoice, string])}
                      hint={MODE_CHOICES.find(([v]) => v === modeChoice(current.settings))?.[2]}
                    />
                  </div>
                  <label className="field">
                    <span className="field-label">Name (optional)</span>
                    <input value={current.name} onChange={(e) => up({ name: e.target.value })} placeholder="Tells apart settings of the same type, e.g. Deep, Blue, Fast" />
                  </label>
                  <div className="grid3">
                    <Num label="Speed" unit="mm/s" value={current.settings.speed} min={0.1} onChange={(speed) => upS({ speed })} />
                    <Num label="Power" unit="%" value={current.settings.powerMax} min={0} max={100} onChange={(powerMax) => upS({ powerMax })} />
                    <Num label="Passes" value={current.settings.passes} min={1} onChange={(v) => upS({ passes: Math.round(v) })} />
                    {current.settings.mode !== "line" && <Num label="Interval" unit="mm" value={current.settings.interval} min={0.001} step={0.01} onChange={(interval) => upS({ interval })} />}
                    {current.settings.mode === "image" && (
                      <Select<Dither> label="Image mode" value={current.settings.dither} onChange={(dither) => upS({ dither })}
                        options={[["jarvis", "Jarvis"], ["stucki", "Stucki"], ["floyd", "Floyd–Steinberg"], ["atkinson", "Atkinson"], ["ordered", "Ordered"], ["threshold", "Threshold"], ["grayscale", "Grayscale"]]} />
                    )}
                    {(machine?.motion === "galvo" || current.settings.frequencyKhz !== 30) && (
                      <Num label="Frequency" unit="kHz" value={current.settings.frequencyKhz} min={1} onChange={(frequencyKhz) => upS({ frequencyKhz })} />
                    )}
                  </div>
                  <div className="toggles">
                    <Toggle label="Air assist" value={current.settings.airAssist} onChange={(airAssist) => upS({ airAssist })} />
                    <Toggle label="Tested on a real cut" value={current.tested} onChange={(tested) => up({ tested })} />
                  </div>
                  <label className="field"><span className="field-label">Notes</span>
                    <textarea rows={2} value={current.notes} onChange={(e) => up({ notes: e.target.value })} placeholder="Focus, air, supplier, what to watch for…" />
                  </label>
                </fieldset>
                <div className="row lib-actions">
                  {(
                    <>
                      <button className="btn" onClick={() => duplicateEntry(current.id)}>Duplicate</button>
                      {machine && current.machineId !== machine.id && (
                        <button className="btn" onClick={() => up({ machineId: machine.id, machineName: machine.name })} title="Re-tag this setting for the selected machine">Use for this machine</button>
                      )}
                      <button className="btn danger" onClick={async () => {
                        if (await ask(`Delete “${entryLabel(current)}” from the library?`, { title: "Delete setting", kind: "warning" })) { deleteEntry(current.id); setSel(null); }
                      }}>Delete</button>
                    </>
                  )}
                  <span className="spacer" />
                  <button className="btn go" disabled={!activeLayer} onClick={() => { applyEntry(activeLayer!.id, current); toast(`Applied to layer “${activeLayer!.name}”.`); }}>
                    Apply to “{activeLayer?.name ?? "layer"}”
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
