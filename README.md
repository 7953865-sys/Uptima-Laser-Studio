# PiLight

Laser design and control for diode, CO2, fiber, MOPA and UV lasers — a cleaner, faster alternative to other tools like Lightburn.

It offers some huge advantages:
- The goal from the start was to offer a simpler user experience
- Adding lasers is more helpful and finding your laser actually works
- There is a virtual diode laser you can add if you just want to play around
- For galvo laser users, there is an advanced smart alignment tool that looks 81 points and require you to take and photo and only two measurements
- There is lots of advanced capability, but it is kept out of the way until you need it. 
- Best of all PiLight is free and open source

Rust core, native desktop app (Tauri 2) for macOS, Windows and Linux.

## Run


## Run

```bash
npm install
npm run app            # dev mode with hot reload
npx tauri build        # release installers for the current OS
npm run virtual-laser  # standalone virtual GRBL laser on 127.0.0.1:2323
```

`virtual-laser` options: `--host 0.0.0.0` (allow LAN clients), `--port 2323`, `--bed 400x400`, `--speed 10` (sim multiplier), `--max-rate 6000`.
Point any GRBL sender (LightBurn's GRBL device over network, UGS, CNCjs) at it to test without hardware.

## xTool

| Model | Connection | Status |
|---|---|---|
| D1 / D1 Pro / D1 Pro 2.0 | USB, Wi-Fi (local HTTP API: upload → run, pause/resume/stop, progress) | Implemented; verify on hardware |
| S1 | USB (start sequence from xTool's LightBurn setup) | Experimental |
| F1, P2/P2S, M1, F2, newer firmware | xTool's encrypted network protocol | Not supported — design + virtual laser only |

USB is streamed one line at a time and stops if the machine stops answering. Test the Wi-Fi workflow without hardware:

```bash
npm run virtual-xtool -- --port 8080 --speed 10   # then connect PiLight's xTool Wi-Fi to 127.0.0.1:8080
```

Protocol details come from public, capture-based documentation (github.com/1RandomDev/xTool-Connect) and xTool's
published LightBurn profiles — not from xTool's own software.

## Headless test cuts

```bash
npm run virtual-laser -- --port 2323 --speed 200     # in one terminal
npm run test-cut -- design.json --kerf 0.15 --tcp 127.0.0.1:2323 --out test-cuts/my-job
```

Applies kerf compensation, generates G-code with the real planner, streams it to the virtual laser with GRBL
flow control (reporting any `error:`/`ALARM`), replays it to capture every burn, and renders `overview.png` plus
a 30 px/mm `corner-closeup.png` (blue = design outline, black = burn). `test-cuts/box-default/` holds the first run.

## Layout

| Path | What |
|---|---|
| `crates/core` | Document model, machine profiles, geometry, dithering, bitmap tracing, toolpath planner, output drivers (`output.rs`), G-code + time estimate |
| `crates/xtool` | xTool D1-series Wi-Fi client (HTTP), tiny HTTP layer, virtual D1 server (`virtual-xtool`) |
| `crates/grbl-sim` | Virtual GRBL 1.1 controller (real protocol, real-time motion, burn events) + `virtual-laser` TCP server |
| `src-tauri` | Desktop shell: native menus (`menu.rs`), transports (`link.rs`: serial / TCP / virtual), laser sessions (`session/`: GRBL, xTool), commands (`main.rs`) |
| `src` | UI: design canvas, layers & cut settings, laser panel, virtual laser (Three.js), machine-code view |

## Architecture: adding a new controller (xTool, Ruida, BJJCZ…)

1. **Output** — implement `OutputDriver` in `crates/core/src/output.rs` (`Job` → `Payload::Text` or `Payload::Binary`) and return it from `driver_for`.
   The planner already produces a machine-neutral `Job` (moves with power/feed), so nothing upstream changes.
2. **Transport** — reuse `SerialLink` / `TcpLink`, or add a `Link` (USB, HTTP, WebSocket) in `src-tauri/src/link.rs`.
3. **Session** — add a protocol loop beside `session::run_grbl` that accepts the same `Cmd` enum, and select it in `connect`.

Until a driver exists, jobs for that machine fall back to GRBL G-code so they still run on the virtual laser.

## Tests

```bash
cargo test -p pilight-core -p grbl-sim
```
