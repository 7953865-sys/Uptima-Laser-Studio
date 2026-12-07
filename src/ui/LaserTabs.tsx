// The laser tabs (CLAUDE.md "Connection numbers and several lasers at once"): one tab per laser and its design,
// above the work area and the right-hand panels; the toolbars and the tool rail stay outside and act on the tab in
// front. Each tab says its file, its laser, how it is (a dot: not connected, ready, running with %, alarm) and
// whether it has unsaved changes.
import { t } from "../lib/i18n";
import { useStore } from "../lib/store";
import { closeTabAsking, goToTab, newLaserTab, tabLabels, type TabLabel } from "../lib/tabs";

/** The dot's look and what it says */
function dotOf(l: TabLabel): { cls: string; tip: string } {
  if (l.alarm) return { cls: "alarm", tip: t("The laser reports an alarm") };
  if (l.running) return { cls: "running", tip: t("Running: {pct} % done", { pct: l.pct }) };
  if (l.connected) return { cls: "ready", tip: t("Connected") };
  return { cls: "off", tip: t("Not connected") };
}

export function LaserTabs() {
  // the labels change with the front tab's state and when a background tab's laser says something (tabsSeq)
  const key = useStore(() => JSON.stringify(tabLabels()));
  const front = useStore((s) => s.tabId);
  const labels = JSON.parse(key) as TabLabel[];
  const many = labels.length > 1;
  return (
    <div className="laser-tabs" role="tablist">
      {labels.map((l) => {
        const dot = dotOf(l);
        const name = l.laser ? `${l.file} — ${l.laser}` : l.file;
        return (
          <div
            key={l.id}
            role="tab"
            aria-selected={l.id === front}
            className={`laser-tab${l.id === front ? " on" : ""}`}
            title={`${name}${l.dirty ? ` (${t("unsaved changes")})` : ""} · ${dot.tip}`}
            onMouseDown={(e) => { if (e.button === 0) goToTab(l.id); }}
            onAuxClick={(e) => { if (e.button === 1 && many) void closeTabAsking(l.id); }}
          >
            <span className={`tab-dot ${dot.cls}`} />
            <span className="tab-file">{l.file}</span>
            {l.laser && <span className="tab-laser">{l.laser}</span>}
            {l.running && <span className="tab-pct">{l.pct} %</span>}
            {l.dirty && <span className="tab-dirty" aria-label={t("unsaved changes")}>•</span>}
            {many && (
              <button
                className="tab-close"
                title={t("Close Tab")}
                onMouseDown={(e) => e.stopPropagation()}
                onClick={() => void closeTabAsking(l.id)}
              >
                ×
              </button>
            )}
          </div>
        );
      })}
      <button className="laser-tab-new" title={t("New Tab (another laser and design)")} onClick={() => newLaserTab()}>
        +
      </button>
    </div>
  );
}
