// "Allow PiLight on your laser": shown while an xTool waits for the user to accept the connection (a button on
// the laser, or a prompt on its screen). People don't watch the Console, and the laser only waits 2 minutes.
import { useEffect, useState } from "react";
import { events } from "../lib/api";
import { connectLaser, disconnectLaser } from "../lib/actions";
import { useStore } from "../lib/store";

type Pairing = { state: "waiting" | "done" | "failed"; text: string; seconds: number };

export function PairingPrompt() {
  const machine = useStore((s) => s.machine);
  const [p, setP] = useState<Pairing | null>(null);
  const [left, setLeft] = useState(0);
  useEffect(() => {
    const un = events.pairing((e) => {
      if (e.state === "done") return setP(null);
      setP(e);
      setLeft(e.seconds);
    });
    return () => { un.then((f) => f()); };
  }, []);
  useEffect(() => {
    if (p?.state !== "waiting") return;
    const t = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(t);
  }, [p]);
  if (!p) return null;
  const galvo = machine?.motion === "galvo";
  const cancel = () => { setP(null); disconnectLaser(); };
  const retry = async () => { setP(null); await disconnectLaser(); connectLaser(); };
  const time = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  return (
    <div className="modal-back">
      <div className="modal pairing-dialog" role="dialog" aria-label="Allow PiLight on your laser">
        {p.state === "waiting" ? (
          <>
            <div className="pairing-icon" aria-hidden>🔗</div>
            <h2>Allow PiLight on your laser</h2>
            <p>
              {machine?.name ?? "Your laser"} is asking whether to let PiLight connect.{" "}
              {galvo ? "Accept it on the laser's screen, or press its button." : "Press the button on the laser, or accept it on its screen."}
            </p>
            <p className="muted-text">This only happens the first time. Waiting {time}…</p>
            <div className="row"><span className="spacer" /><button className="btn" onClick={cancel}>Cancel</button></div>
          </>
        ) : (
          <>
            <h2>The laser didn't allow PiLight</h2>
            <p>{/timed out|timeout|no answer/i.test(p.text) ? "Nobody accepted it on the laser in time." : p.text}</p>
            <p className="muted-text">Try again, and accept it on the laser when it asks (its button, or its screen).</p>
            <div className="row">
              <span className="spacer" />
              <button className="btn" onClick={() => setP(null)}>Close</button>
              <button className="btn primary" autoFocus onClick={retry}>Try again</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
