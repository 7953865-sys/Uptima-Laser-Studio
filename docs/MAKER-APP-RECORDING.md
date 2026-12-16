# Recording the maker's app for every laser — design (approved 2026-12-02)

**Since 2026-12-16** the recorder is a crate of its own (`crates/laserlink`), shared by PiLight's laser test and the
standalone **PiLight Recorder** (`recorder/`). Way B, the bridge, is the standard there (the user: no password, no
driver); the CLAUDE.md section "PiLight Recorder" has the current state. Below: the 2026-12-02 design.

Today (2026-12-02): xTool on the network, Mac only. `recorder.rs` + `xtool::capture::proxy_until`, a pf redirect (password
prompt), recorder's own link from source ports 40000–40999, `blank()` unmasks WebSocket frames and X-es private
values. Step 1 (network GRBL, both ways) step 2 (USB GRBL via a TCP bridge) step 3 (Ruida over UDP) and step 4 (Linux redirect) built 2026-12-02; see CLAUDE.md for what is verified.

## Two ways to get the app's traffic into PiLight

A. **Redirect** (today's way). The app is unchanged; the system sends its connections to the laser's IP into
   PiLight. Needs an admin password. Mac: pf (done). Linux: nftables via `pkexec` (graphical password prompt).
   Windows: only with WinDivert (a signed driver PiLight would ship), so not planned.
B. **Point the app at PiLight** (new). The tester puts `127.0.0.1` (and a port PiLight shows) in the app's
   device settings. PiLight passes everything on to the real laser and records it. No password, and it works the
   same on Mac, Windows and Linux. Costs one change in the app's settings, which the tester has to undo after (the
   step says so at Stop, with the exact old value).

Use A where the app finds the laser by itself (xTool Studio). Use B where the address is typed in anyway
(LightBurn for GRBL and Ruida), and for USB, where A isn't possible.

## Per transport

| Laser / link | How | Notes |
|---|---|---|
| GRBL / FluidNC / grblHAL on the network (TCP 23, FluidNC also 80/81 WebSocket) | A on Mac (same recorder, ports from the laser: 23 or `Machine.address`'s port), or B (LightBurn device → Ethernet/TCP → 127.0.0.1:port) | plain TCP: `proxy_until` already forwards non-TLS as-is. Only change: the port list per laser |
| GRBL over USB serial | B only: PiLight opens the real serial port (it already does for connecting) and serves 127.0.0.1:port over TCP; the tester adds a copy of their laser in LightBurn as **GRBL, Ethernet/TCP, 127.0.0.1** | Mac pseudo-terminals don't show in LightBurn (Qt lists only ports macOS registers), Linux the same; Windows would need com0com. The TCP bridge works on all three with no driver. Differences: LightBurn doesn't reset the board on a TCP connect (we record that as it happens). Apps that only do serial (LaserGRBL, Windows-only) can't be recorded this way |
| Ruida on the network (UDP: LightBurn → laser 50200, laser → LightBurn 40200) | B: LightBurn's Ruida IP set to 127.0.0.1; PiLight listens on 127.0.0.1:50200, forwards to the laser from the network address's port 40200 and passes the answers back | to be checked: macOS letting PiLight bind <lan-ip>:40200 while LightBurn holds *:40200 (SO_REUSEADDR). If not, A with a pf UDP rule. Ruida bytes are scrambled: blanking/reading uses a descrambled copy (public algorithm, magic byte 0x88 etc., found from the first packet's checksum) |
| Ruida over USB | later | its USB serial protocol frames differently from UDP; LightBurn only offers USB or UDP for Ruida, so B would mean UDP-to-USB translation. Not planned now |
| EZCAD / BJJCZ (raw USB, EzCad2 Windows-only) | out of scope | needs a USB capture (USBPcap + Wireshark on Windows) and PiLight reading .pcapng. A tester could send a pcap by hand; no in-app step |

## Which app the step names

New catalog field `makerApp` (by maker/model, fallback by controller): xTool → "xTool Studio"; Ruida, GRBL
diodes → "LightBurn" (Creality, Atomstack… their own app only where it talks over a link we can record).
Step title "Show PiLight how <app> does it"; a small "Which app do you use?" choice when the laser has more than
one. The step's instructions are per way (A: "Start, password, open the app"; B: "In LightBurn, Devices → … set
address to 127.0.0.1, port N; Stop; set it back to <old>").

## Blanking, generalized

The log stays JSONL, one line per chunk, plus `"link":"tcp"|"tls"|"udp"|"serial"`. `blank()` becomes:
1. Per stream, a **decoder** gives a readable view in place, same length: WebSocket unmask (as now), Ruida
   descramble (bijective per byte, so the file stores the descrambled bytes and says so), others unchanged.
2. Private values found in the readable text: JSON keys (as now), `key=value` (as now; catches FluidNC
   `$Sta/Password=`, `$Sta/SSID=`), plus `key:value` text (FluidNC/ESP3D `SSID:…`, `[MSG:… IP=…]` doesn't need
   hiding). Overwritten with X, same length.
3. GRBL serial numbers: `$I` build lines `[OPT…]`/`[VER:…:serial]` — the text after the second colon of `VER` is
   hidden when it looks like an ID.
Unit tests per decoder (Rust).

## Order

1. Generalize the recorder (Rust): per-laser port list and link kind; way B for TCP ("point the app at PiLight",
   127.0.0.1:free port → laser). Covers network GRBL on all three systems. Wizard step for non-xTool lasers
   (TypeScript), `makerApp` in the catalog. Tests: blank for text protocols; a proxy test against the virtual
   GRBL laser (`npm run virtual-laser`), so it's checkable here without hardware.
2. Serial GRBL: TCP→serial bridge (Rust), same wizard step with LightBurn instructions. Checkable with the
   virtual laser only as TCP; real check on the shop Mac with the Ortur (low power, scrap, user's say-so).
3. Ruida UDP: relay + descramble (Rust, tests on known scrambled bytes). No Ruida here: first real check by a tester.
4. Linux redirect (pkexec + nft) for apps that find the laser by themselves. Windows redirect: not planned.

Not verifiable here: LightBurn actually connecting to 127.0.0.1 (can be tried on this Mac with the virtual laser
if the user lets me drive LightBurn, or the user tries it), Ruida anything, Windows/Linux GUI.
