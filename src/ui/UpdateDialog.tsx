// Help ▸ Check for Updates: the newest PiLight on GitHub, what's new in it, and Install and Restart.
// The repo is private, so PiLight needs a GitHub token that can read it (Rust: updater.rs).
import { useEffect, useState } from "react";
import { ask, message } from "@tauri-apps/plugin-dialog";
import { api, inTauri, type UpdateInfo } from "../lib/api";
import { getPrefs } from "../lib/prefs";
import { getState, setState, useStore } from "../lib/store";
import { Markdown } from "./Markdown";

/** what a start-up check found, so the dialog opens on it without asking GitHub again */
let found: UpdateInfo | null = null;

/** At start-up (if that's switched on): quietly ask GitHub, and open the dialog only for a newer PiLight. */
export function checkAtStart() {
  if (!inTauri) return;
  // the last update couldn't swap the app (macOS refused): say how to finish it by hand
  api.updateFailed().then((mnt) => {
    if (mnt == null) return;
    void message(
      mnt
        ? "PiLight couldn't replace itself in Applications: macOS didn't allow it. The new version is open in a Finder window: drag PiLight onto the Applications folder there, choose Replace, then open PiLight again."
        : "PiLight couldn't replace itself in Applications: macOS didn't allow it. Download the new version from the release page and drag PiLight onto Applications, choosing Replace.",
      { title: "Update not finished", kind: "warning" },
    );
  }).catch(() => {});
  if (!getPrefs().checkUpdatesOnStart) return;
  setTimeout(async () => {
    try {
      if (!(await api.updateTokenStatus()).source) return;
      const info = await api.updateCheck();
      if (info.newer) {
        found = info;
        setState({ updateOpen: true });
      }
    } catch {
      // offline or no access: say nothing at start-up
    }
  }, 4000);
}

const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`;

export function UpdateDialog() {
  const open = useStore((s) => s.updateOpen);
  const [info, setInfo] = useState<UpdateInfo | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState<"" | "checking" | "downloading">("");
  const [prog, setProg] = useState<{ done: number; total: number } | null>(null);
  const [tokenFrom, setTokenFrom] = useState<string | null>(null);
  const [tokenText, setTokenText] = useState("");

  const check = async () => {
    setErr("");
    setBusy("checking");
    try {
      setTokenFrom((await api.updateTokenStatus()).source);
      setInfo(await api.updateCheck());
    } catch (e) {
      setInfo(null);
      setErr(String(e));
    } finally {
      setBusy("");
    }
  };

  useEffect(() => {
    if (!open) return;
    setProg(null);
    if (found) {
      setInfo(found);
      found = null;
      api.updateTokenStatus().then((t) => setTokenFrom(t.source)).catch(() => {});
    } else check();
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const un = api.onUpdateProgress(setProg);
    return () => { un.then((f) => f()); };
  }, [open]);

  if (!open) return null;
  const close = () => busy !== "downloading" && setState({ updateOpen: false });

  const saveToken = async () => {
    try {
      await api.updateSetToken(tokenText);
      setTokenText("");
      await check();
    } catch (e) {
      setErr(String(e));
    }
  };

  const install = async () => {
    if (!info?.assetId || !info.assetName) return;
    if (getState().dirty && !(await ask("PiLight restarts to update. Unsaved changes will be lost unless autosave has kept them. Update anyway?", { title: "Update PiLight", kind: "warning" }))) return;
    setErr("");
    setBusy("downloading");
    try {
      await api.updateInstall(info.assetId, info.assetName);
      // PiLight quits from here; the installer takes over
    } catch (e) {
      setErr(String(e));
      setBusy("");
    }
  };

  const linux = !info?.assetId && info?.newer;
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal update-dialog" role="dialog" aria-label="Check for Updates">
        <header>
          <h2>PiLight Updates</h2>
          <button className="icon-btn" onClick={close} disabled={busy === "downloading"}>✕</button>
        </header>
        <div className="update-body">
          {busy === "checking" && <p>Looking for a newer PiLight…</p>}
          {info && !busy && !info.newer && <p>You have the newest PiLight, version {info.current}.</p>}
          {info?.newer && (
            <>
              <p><b>PiLight {info.latest}</b> is out. You have {info.current}.</p>
              {info.notes && <Markdown className="update-notes" text={info.notes} />}
              {linux && <p className="muted-text">There's no Linux package to install yet: update from the source as usual.</p>}
            </>
          )}
          {busy === "downloading" && (
            <div className="update-progress">
              <progress value={prog?.done ?? 0} max={prog?.total || info?.assetSize || 1} />
              <span className="muted-text">
                {prog ? `${mb(prog.done)} of ${mb(prog.total || info?.assetSize || 0)}` : "Starting the download…"} · PiLight restarts when it's in place
              </span>
            </div>
          )}
          {err && <p className="update-error">{err}</p>}
          <details className="update-token" open={!tokenFrom}>
            <summary>GitHub access {tokenFrom ? `(using ${tokenFrom === "gh" ? "the GitHub CLI's sign-in" : tokenFrom === "saved" ? "your saved token" : "GH_TOKEN"})` : "(needed)"}</summary>
            <p className="muted-text">
              PiLight's releases are in a private GitHub repo. Paste a GitHub token that can read it (a fine-grained token with
              read access to the PiLight repo's contents). It stays on this computer.
            </p>
            <div className="row">
              <input type="password" value={tokenText} onChange={(e) => setTokenText(e.target.value)} placeholder="github_pat_…" spellCheck={false} />
              <button className="btn small" disabled={!tokenText.trim()} onClick={saveToken}>Save</button>
              {tokenFrom === "saved" && <button className="btn small" onClick={() => { setTokenText(""); api.updateSetToken("").then(check); }}>Forget</button>}
            </div>
          </details>
        </div>
        <footer>
          {info?.page && <button className="btn small" onClick={() => api.openUrl(info.page)}>Release page</button>}
          <span style={{ flex: 1 }} />
          <button className="btn" onClick={check} disabled={!!busy}>Check again</button>
          {info?.newer && info.assetId && (
            <button className="btn primary" onClick={install} disabled={!!busy}>Install and Restart</button>
          )}
        </footer>
      </div>
    </div>
  );
}
