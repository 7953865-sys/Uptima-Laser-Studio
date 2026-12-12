// Help: reporting a problem or idea, and the laser test.
import { open } from "@tauri-apps/plugin-dialog";
import { api } from "../api";
import { getState, setState, toast } from "../store";
import type { Machine } from "../types";
import { galvoCard } from "../caps";
import { simulating } from "../connKinds";
import { disconnectLaser } from "./laser";

// ---------------------------------------------------------------- bug reports

/** Public repository where people report problems and suggest features. */
export const ISSUES_REPO = "https://github.com/stevemakeseverything/PiLight-issues";
const CONNECTION: Record<string, string> = {
  serial: "USB", tcp: "Wi-Fi / network", "xtool-wifi": "Wi-Fi / network", "xtool-v2": "Wi-Fi / network",
  file: "Not connected / saving files", virtual: "Simulated",
};

/** Open a new report in the browser with PiLight's version, the computer and the laser filled in. */
/** Help ▸ Set Up My Laser… (`SetupChecklist.tsx`): for the laser picked in the Laser panel. Galvo-card lasers keep
 *  theirs in Laser Settings ▸ Advanced, so that opens there. */
export function openSetupChecklist() {
  const m = getState().machine;
  if (!m) return toast("Add a laser first (the + button in the Laser panel).", "error");
  setState(galvoCard(m) ? { machineDraft: m, setupOpen: true } : { setupOpen: true });
}

/** Laser test: walk through connecting, framing, a tiny burn, Measure and the camera, and send a report.
 *  For the given laser (just added), or the one picked in the Laser pane. */
export function openLaserTest(m?: Machine) {
  const s = getState();
  const machine = m ?? (s.machine ? { ...s.machine, connKind: s.connKind, address: s.address } : null);
  if (!machine) return toast("Add a laser first (the + button in the Laser panel).", "error");
  // the test is of the laser itself
  if (simulating(s)) return toast("Press Stop Simulating in the Laser panel first, then test the laser itself.", "info");
  if (s.connected && m && s.machine?.id !== m.id) disconnectLaser();
  setState({ laserTest: machine });
}

export async function reportIssue(kind: "bug" | "feature") {
  const q = new URLSearchParams({ template: `${kind}.yml` });
  const m = getState().machine;
  const laser = m ? (m.maker && m.model ? `${m.maker} ${m.model}` : m.name) : "none";
  if (kind === "bug") {
    const [version, os] = await Promise.all([
      import("@tauri-apps/api/app").then((a) => a.getVersion()).catch(() => ""),
      api.osVersion().catch(() => ""),
    ]);
    if (version) q.set("version", version);
    if (os) {
      q.set("os", os.startsWith("macOS") ? "macOS" : os.startsWith("Windows") ? "Windows" : "Linux");
      q.set("os_version", os);
    }
    q.set("laser", laser);
    const conn = CONNECTION[getState().connKind];
    if (conn) q.set("connection", conn);
  } else if (m) {
    q.set("laser", laser);
  }
  const url = `${ISSUES_REPO}/issues/new?${q}`;
  try {
    await api.openUrl(url);
  } catch (e) {
    toast(`Couldn't open your browser: ${e}`, "error");
  }
}
