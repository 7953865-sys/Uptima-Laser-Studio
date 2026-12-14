// Help ▸ Using an AI Assistant: what an assistant (Claude…) can do in PiLight, switching it on,
// connecting it, and what it can never do (start the laser). The machinery: src/lib/mcp.ts, mcp.rs.
import { useEffect, useState } from "react";
import { api, inTauri, type McpInfo } from "../lib/api";
import { mcpSetup } from "../lib/mcp";
import { usePrefs } from "../lib/prefs";
import { setState, toast, useStore } from "../lib/store";

export function AssistantHelp() {
  const open = useStore((s) => s.helpOpen === "assistant");
  const prefs = usePrefs();
  const [info, setInfo] = useState<McpInfo | null>(null);
  useEffect(() => {
    if (!open || !inTauri) return;
    api.mcpConfig(prefs.mcpEnabled, prefs.mcpAllowMotion).then(setInfo).catch(() => {});
  }, [open, prefs.mcpEnabled, prefs.mcpAllowMotion]);
  if (!open) return null;
  const close = () => setState({ helpOpen: null });
  const exe = info?.exe ?? "";
  const { desktop, code } = mcpSetup(exe);
  const copy = (text: string, what: string) => navigator.clipboard.writeText(text).then(() => toast(`${what} copied.`)).catch(() => toast("Couldn't copy.", "error"));
  const status = !prefs.mcpEnabled
    ? "Off. Switch it on in Preferences first."
    : info?.error
      ? `Switched on, but not running: ${info.error}`
      : info?.running
        ? `On, and listening on this computer only.${prefs.mcpAllowMotion ? " Assistants may move the laser (laser off)." : " Moving the laser is off."}`
        : "Starting…";
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && close()} onKeyDown={(e) => e.key === "Escape" && close()}>
      <div className="modal gs-dialog assistant-help" role="dialog" aria-label="Using an AI Assistant">
        <header>
          <h2>Using an AI Assistant</h2>
          <button className="icon-btn" onClick={close}>✕</button>
        </header>
        <div className="gs-body">
          <section>
            <p>
              An AI assistant such as <b>Claude</b> can work in PiLight with you: you describe what you want, and it draws it on
              the open design, sets up the layers and prepares the job. You watch every change appear on the canvas, and
              <b> Undo</b> takes back anything you don't like. It works with any assistant that supports MCP (the Model
              Context Protocol), such as Claude Desktop and Claude Code.
            </p>
            <div className="muted-text">Try asking:</div>
            <ul>
              <li>“Make a 100 mm round coaster with ‘Steve's Workshop’ round the edge and a star in the middle. Cut the outline, engrave the rest.”</li>
              <li>“Nest these parts as tightly as you can with 2 mm between them.”</li>
              <li>“Set the cut layer to my 3 mm basswood setting and tell me how long the job will take.”</li>
              <li>“Put the names in this list on 12 name tags, 60 × 20 mm, in a grid.”</li>
            </ul>
          </section>

          <section>
            <h3>1 · Switch it on</h3>
            <p>PiLight ▸ Preferences ▸ Assistant: turn on <b>Let AI assistants work in PiLight</b>.</p>
            <div className={`assistant-status ${prefs.mcpEnabled && info?.running ? "on" : ""}`}>{status}</div>
            <div className="row">
              <button className="btn small" onClick={() => setState({ helpOpen: null, prefsOpen: true })}>Open Preferences…</button>
            </div>
          </section>

          <section>
            <h3>2 · Connect your assistant</h3>
            <p>
              <b>Claude Desktop:</b> Settings ▸ Developer ▸ Edit Config. Paste this into the file (or add the “pilight” part to
              the <code>mcpServers</code> already there), save, and quit and reopen Claude Desktop.
            </p>
            {exe && <pre className="mcp-snippet">{desktop}</pre>}
            <p><b>Claude Code:</b> run this once in a terminal; PiLight is then there in every session.</p>
            {exe && <pre className="mcp-snippet">{code}</pre>}
            <p><b>Other assistants:</b> add an MCP server that runs <code>{exe || "PiLight"}</code> with the argument <code>--mcp</code>.</p>
            <div className="row">
              <button className="btn small" disabled={!exe} onClick={() => copy(desktop, "Claude Desktop settings")}>Copy for Claude Desktop</button>
              <button className="btn small" disabled={!exe} onClick={() => copy(code, "Claude Code command")}>Copy Claude Code command</button>
            </div>
            <div className="muted-text">
              These point at this copy of PiLight. If you move it or install it somewhere else, copy them again.
            </div>
          </section>

          <section>
            <h3>What it can do</h3>
            <ul>
              <li>See the design, its layers and their settings, your material library, the laser's status, and a picture of the design to check its own work.</li>
              <li>Add artwork, shapes and text; move, size, turn, group, weld, offset, array and nest them; delete them.</li>
              <li>Add layers and change their settings, or apply a material from your library.</li>
              <li>Prepare the job: running time, size and any warnings. Save the project.</li>
              <li>If you allow it: home the laser, jog the head, frame the job and turn the rotary, all with the laser off.</li>
            </ul>
          </section>

          <section className="assistant-safety">
            <h3>What it can never do</h3>
            <p>
              <b>Start the laser.</b> Only you can, with <b>Start</b>. PiLight gives the assistant no way to start a job, fire the
              beam or send its own commands to the laser, and while it's working PiLight refuses anything that could turn the
              laser on. When a job is ready it asks you to check it and press Start.
            </p>
            <p className="muted-text">
              If you press Start at the moment the assistant is doing something, PiLight asks you to press it again in a moment.
              Moving the laser is a separate switch, off until you turn it on: leave it off whenever someone might have their hands
              in the machine.
            </p>
          </section>

          <section>
            <h3>Good to know</h3>
            <ul>
              <li>PiLight must be open with the switch on. If it isn't, the assistant says so and asks you to open it.</li>
              <li>The assistant works in millimeters, whatever units you see.</li>
              <li>Each change is one step of Undo (⌘Z / Ctrl+Z), just like your own.</li>
              <li>
                The connection stays on this computer and needs a secret key that only your assistant's settings know. What the
                assistant reads from PiLight (your design, layers, materials and pictures of the design) goes to the assistant's
                service, like anything you share in a chat with it.
              </li>
            </ul>
          </section>
        </div>
        <footer>
          <span className="spacer" />
          <button className="btn primary" onClick={close}>Close</button>
        </footer>
      </div>
    </div>
  );
}
