// Opened from the menu or by clicking the name in the toolbar.
import { useEffect, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { setState, useStore } from "../lib/store";
// the app icon, drawn from its source (app-icon.svg), so it stays sharp at any size
import appIcon from "../assets/app-icon.svg";

export function AboutDialog() {
  const open = useStore((s) => s.aboutOpen);
  const [version, setVersion] = useState("");
  useEffect(() => { if (open) getVersion().then(setVersion).catch(() => {}); }, [open]);
  if (!open) return null;
  const close = () => setState({ aboutOpen: false });
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal about-dialog" role="dialog" aria-label="About Uptima Laser Studio">
        <button className="icon-btn about-x" onClick={close} autoFocus>✕</button>
        <img className="about-logo" src={appIcon} alt="" />
        <div className="about-text">
          <div className="about-name">Uptima Laser Studio</div>
          <div className="about-version">Windows preview based on PiLight</div>
          {version && <div className="about-version">Version {version}</div>}
          <div className="about-legal">
            Copyright © 2026 PiLight Developers
            <br />
            Licensed under MIT or Apache-2.0.
          </div>
        </div>
      </div>
    </div>
  );
}
