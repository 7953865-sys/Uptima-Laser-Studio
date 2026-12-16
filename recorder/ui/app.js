// PiLight Recorder's screens: pick the laser, set up, follow the checklist, send. Plain JavaScript, no build step.
const call = (name, args) => window.__TAURI__.core.invoke(name, args);
const $ = (id) => document.getElementById(id);

// On Windows only the bridge works so far: USB and network GRBL lasers, and Ruidas
const WINDOWS = /Windows/.test(navigator.userAgent);
const APPS = ["LightBurn", "xTool Studio", "PiLight", "Another app"];
const STEPS = [
  { id: "connect", title: "Connect the laser", mark: "Connect" },
  { id: "frame", title: "Frame a 20 mm square", mark: "Frame" },
  { id: "run", title: "Run the square", mark: "Run" },
  { id: "pause", title: "Run it, pause, resume", mark: "Pause and resume" },
  { id: "stop", title: "Run it, stop partway", mark: "Stop" },
];

const s = {
  page: "laser", busy: "", error: "",
  found: null, pick: null, manual: false, kind: "grbl", address: "",
  app: "LightBurn", other: "", model: "", listen: false,
  rec: null, at: 0, from: 0, quiet: false, answers: [], comment: "", failing: false, stopping: false,
  text: "", note: "", contact: "", saved: false, sent: null,
};

const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const size = (n) => (n < 1024 ? `${n} bytes` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
const appName = () => (s.app === "Another app" ? s.other.trim() || "your laser app" : s.app);
const laser = () => (s.manual ? { kind: s.kind, name: "", address: s.address.trim(), baud: 0 } : s.pick);
const host = () => laser().address.split(":")[0];
const port = () => laser().address.split(":")[1] ?? "23";
/** Why this laser can't be recorded on this computer: [heading, text], or null when it can. */
const cant = (k) =>
  k === "usb"
    ? WINDOWS
      ? ["This laser can't be recorded yet", "PiLight Recorder can't see what goes over USB to a galvo laser like this one yet. That's planned for Windows."]
      : ["This laser needs a Windows PC to record", "A Mac doesn't let any app see what goes over USB to a galvo laser like this one. A Windows version that can is planned."]
    : WINDOWS && (k === "xtool" || k === "network")
      ? ["This laser needs a Mac to record", `On Windows, PiLight Recorder can't record ${k === "xtool" ? "xTool lasers" : "this kind of laser"} yet. If you can use a Mac, run the Mac version there.`]
      : null;
/** The first page is filled in. */
const ready = () => {
  const l = laser();
  return !!l && !cant(l.kind) && !!s.model.trim() && (!s.manual || /^\d+\.\d+\.\d+\.\d+(:\d+)?$/.test(s.address.trim()));
};
/** How this laser is recorded: "bridge" (the app talks to the recorder), or "listen" / "redirect" (the app isn't changed). */
const way = () => {
  const k = laser().kind;
  return k === "xtool" ? "redirect" : k === "network" || (s.listen && k !== "serial") ? "listen" : "bridge";
};

function draw() {
  const order = ["laser", "setup", "steps", "send"];
  [...$("where").children].forEach((li, i) => {
    const now = order.indexOf(s.page);
    li.className = i === now ? "now" : i < now ? "done" : "";
    if (i === now) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
  });
  const [page, foot] = PAGES[s.page]();
  // keep the typing place when a page is drawn again
  const a = document.activeElement, id = a?.id, sel = a?.selectionStart;
  $("page").innerHTML = page + (s.error ? `<p class="bad" role="alert">${esc(s.error)}</p>` : "");
  $("foot").innerHTML = foot;
  const again = id && $(id);
  if (again) { again.focus(); try { again.setSelectionRange(sel, sel); } catch { /* not a text box */ } }
}

async function run(busy, f) {
  s.busy = busy; s.error = ""; draw();
  try { await f(); } catch (e) { s.error = String(e); }
  s.busy = ""; draw();
}

const KIND = { serial: "USB", grbl: "Network", ruida: "Network", xtool: "xTool", network: "Network", usb: "USB galvo" };

const PAGES = {
  laser() {
    const l = laser();
    const list = s.found === null
      ? `<p class="soft" role="status">Looking for lasers on USB and your network…</p>`
      : `<div class="lasers">${s.found.map((f, i) => `<button data-do="pick" data-i="${i}" aria-pressed="${!s.manual && s.pick === f}"><b>${esc(f.name || "Laser")}</b><span class="soft small">${KIND[f.kind]}${f.address ? ` · ${esc(f.address)}` : ""}</span></button>`).join("")}
         <button data-do="manual" aria-pressed="${s.manual}"><b>${s.found.length ? "It isn't listed" : "Type its address"}</b><span class="soft small">For a laser on your network</span></button></div>
         ${s.found.length ? "" : `<p class="soft">No laser found. Check it's on and plugged in, and that no other app is connected to it.</p>`}
         <p><button class="link" data-do="find">Look again</button></p>`;
    const typed = s.manual ? `<div class="two"><div><label for="kind">What runs it?</label><select id="kind" data-set="kind">
        ${[["grbl", "GRBL (most diode lasers)"], ["ruida", "Ruida (most CO2 lasers)"], ["xtool", "xTool"], ["network", "Something else, or not sure"]].map(([v, t]) => `<option value="${v}" ${s.kind === v ? "selected" : ""}>${t}</option>`).join("")}</select></div>
        <div><label for="address">Its IP address</label><input id="address" data-set="address" value="${esc(s.address)}" placeholder="192.168.1.50" autocomplete="off" spellcheck="false"></div></div>` : "";
    const no = l && cant(l.kind);
    const about = no
      ? `<div class="box"><h3 style="margin-top:0">${no[0]}</h3><p>${no[1]}</p></div>`
      : l ? `<div class="two"><div><label for="model">Make and model</label><input id="model" data-set="model" value="${esc(s.model)}" placeholder="Ortur Laser Master 3"></div>
          <div><label for="app">App that works with it</label><select id="app" data-set="app">${APPS.map((a) => `<option ${a === s.app ? "selected" : ""}>${a}</option>`).join("")}</select></div></div>
          ${s.app === "Another app" ? `<label for="other">Its name</label><input id="other" data-set="other" value="${esc(s.other)}">` : ""}` : "";
    const ok = ready();
    return [
      `<h2>Which laser?</h2><p>This records what your laser app and your laser say to each other, so PiLight can learn to do the same.</p>${list}${typed}${about}`,
      `<span class="gap"></span><button class="main" data-do="setup" ${ok ? "" : "disabled"}>Next</button>`,
    ];
  },

  setup() {
    const w = way(), app = esc(appName()), k = laser().kind;
    const how = k === "serial"
      ? `<p>Next, you'll add your laser to ${app} once more, at an address this recorder gives you. Your usual one stays as it is.</p><p>If ${app} is connected to the laser now, <b>quit ${app}</b> first: only one app can use the USB port.</p>`
      : w === "bridge"
        ? `<p>Next, you'll change the laser's address in ${app} for a few minutes. At the end you change it back to <code>${esc(laser().address)}</code>.</p>`
        : w === "redirect"
          ? `<p>You use ${app} as you always do. <b>Quit ${app}</b> now if it's open.</p><p>Your Mac asks for your password when you press Start, so the recorder can pass the connection through. It's put back when you finish.</p>`
          : `<p>You use ${app} as you always do. <b>Quit ${app}</b> now if it's open.</p><p>Your Mac asks for your password when you press Start, so the recorder can listen to your laser's address. It stops when you finish.</p>`;
    const swap = !WINDOWS && (k === "grbl" || k === "ruida")
      ? `<p><button class="link" data-do="listen">${s.listen ? "Use the way that needs no password" : "I can't change the address in my app"}</button></p>` : "";
    return [
      `<h2>Get ready</h2><div class="box"><ol class="do">
        <li>Put <b>scrap material</b> on the bed, and wear your laser glasses.</li>
        <li>In ${app}, draw a <b>20 mm square</b>. Set it to <b>Fill</b> at low power, so it takes at least 20 seconds: long enough to pause.</li>
        <li>Stay with the laser the whole time. This app never moves or fires it: you do, in ${app}.</li></ol></div>
        <h3>How it records</h3>${how}${swap}`,
      `<button data-do="back">Back</button><span class="gap"></span><button class="main" data-do="start" ${s.busy ? "disabled" : ""}>${s.busy || "Start recording"}</button>`,
    ];
  },

  steps() {
    const st = STEPS[s.at], app = esc(appName()), listen = s.rec?.listen, k = laser().kind;
    const there = `<code>127.0.0.1</code>${k !== "ruida" && listen && listen !== 23 ? `, port <code>${listen}</code>` : ""}`;
    const connect = way() !== "bridge"
      ? `<ol class="do"><li>Open ${app}.</li><li>Connect to your laser and wait until it's ready.</li></ol>`
      : k === "serial"
        ? `<ol class="do"><li>Open ${app}.</li>${s.app === "LightBurn"
            ? `<li>Choose <b>Devices</b> ▸ <b>Create Manually</b> ▸ <b>GRBL</b> ▸ <b>Ethernet/TCP</b>.</li><li>Address: ${there}. Keep the same work area as your laser.</li>`
            : `<li>Add your laser as a <b>GRBL network</b> laser at ${there}.</li>`}<li>Pick that laser and wait until it's ready.</li></ol>`
        : `<ol class="do"><li>Open ${app}, and your laser's device settings.</li><li>Change its address to ${there}.</li><li>Connect and wait until it's ready.</li></ol>`;
    const x = k === "xtool"; // Studio prepares the job; the laser's own button runs it
    const again = `Move to a fresh spot and ${x ? "send the square again" : "press <b>Start</b> again"}.`;
    const what = {
      connect,
      frame: x ? `<p>If ${app} has a <b>Frame</b> button for your laser, frame the 20 mm square over the scrap. If not, press <b>Skip</b>.</p>` : `<p>With the 20 mm square over the scrap, press <b>Frame</b> in ${app}. Wait until the laser stops moving.</p>`,
      run: x ? `<p>Send the square from ${app}, start it as you always do, and let it finish.</p>` : `<p>Press <b>Start</b> in ${app} and let the square finish.</p>`,
      pause: `<ol class="do"><li>${again}</li><li>About halfway, ${x ? "<b>pause</b> it as you always do" : "press <b>Pause</b>"}. Wait 5 seconds.</li><li>${x ? "<b>Resume</b> it" : "Press <b>Resume</b>"} and let it finish.</li></ol>`,
      stop: `<ol class="do"><li>${again}</li><li>About halfway, ${x ? "<b>stop</b> it as you always do" : "press <b>Stop</b>"}.</li><li>Wait until the laser is still.</li></ol>`,
    }[st.id];
    const tick = { worked: "✓", failed: "✗", skipped: "–" };
    const list = STEPS.map((x, i) => `<li class="${i === s.at ? "now" : ""}" ${i === s.at ? 'aria-current="step"' : ""}><span class="tick ${s.answers[i]?.answer === "failed" ? "bad" : s.answers[i]?.answer === "worked" ? "good" : ""}">${tick[s.answers[i]?.answer] ?? i + 1}</span>${x.title}</li>`).join("");
    const end = s.failing
      ? `<label for="comment">What happened?</label><textarea id="comment" data-set="comment">${esc(s.comment)}</textarea>`
      : s.quiet ? `<p class="bad" role="alert">Nothing was recorded in this step. ${quietHint()}</p>` : "";
    return [
      `<ul class="steps">${list}</ul><div class="box"><h2>${st.title}</h2>${what}<p class="soft">Then press <b>${doneText()}</b> below, so this step is marked in the recording.</p><div class="live"><span id="live" role="status">${live()}</span><button data-do="askStop" ${s.busy || s.stopping ? "disabled" : ""}>Stop recording</button></div></div>${s.stopping ? "" : end}${s.stopping ? stopping() : ""}`,
      s.stopping
        ? `<button data-do="keep" ${s.busy ? "disabled" : ""}>Keep recording</button><span class="gap"></span><button class="main" data-do="stopNow" ${s.busy ? "disabled" : ""}>${s.busy || "Stop recording"}</button>`
        : s.failing
        ? `<button data-do="unfail">Back</button><span class="gap"></span><button class="main" data-do="failed" ${s.busy ? "disabled" : ""}>Next step</button>`
        : `<button data-do="stepBack" ${s.busy ? "disabled" : ""}>Back</button><button data-do="skip" ${s.busy ? "disabled" : ""}>Skip</button><button data-do="fail" ${s.busy ? "disabled" : ""}>It didn't work</button><span class="gap"></span><button class="main" data-do="${s.quiet ? "anyway" : "worked"}" ${s.busy ? "disabled" : ""}>${s.busy || (s.quiet ? "Go on anyway" : doneText())}</button>`,
    ];
  },

  send() {
    if (s.sent) {
      return [`<h2>Sent. Thank you!</h2><p>Your recording's number is</p><p class="number">#${esc(s.sent.number)}</p><p>Mention it if you write to us about this laser. We'll answer on its page.</p>${undo()}`,
        `<button data-do="show">See its page</button><button data-do="save">${s.saved ? "Saved" : "Save a copy"}</button><span class="gap"></span><button class="main" data-do="again">Record another</button>`];
    }
    const n = s.answers.filter((a) => a.seen > 0).length;
    return [
      `<h2>${n ? "Recording finished" : "Nothing was recorded"}</h2>${n ? `<p>${n} of ${STEPS.length} steps have data.</p>` : `<p class="bad">The recorder never saw ${esc(appName())} talk to the laser. ${quietHint()}</p>`}${undo()}
      ${n ? `<label for="note">Anything else we should know? <span class="soft small">(optional, public)</span></label><textarea id="note" data-set="note">${esc(s.note)}</textarea>
      <label for="contact">Your email <span class="soft small">(optional, private)</span></label><input id="contact" data-set="contact" type="email" value="${esc(s.contact)}">
      <p class="soft small" style="margin-top:12px">Sending opens a public page on GitHub with your laser's name, your answers and your notes. The recording and your email go only to PiLight's developer. Passwords, serial numbers and Wi-Fi details the recorder recognizes are blanked out first.</p>
      <details><summary>See what was recorded</summary><pre>${esc(s.text.slice(0, 60000))}</pre></details>` : ""}`,
      `${n ? `<button data-do="save" ${s.busy ? "disabled" : ""}>${s.saved ? "Saved" : "Save as a file"}</button>` : ""}<span class="gap"></span><button data-do="again">Start over</button>${n ? `<button class="main" data-do="send" ${s.busy ? "disabled" : ""}>${s.busy || "Send"}</button>` : ""}`,
    ];
  },
};

const doneText = () => (s.at + 1 < STEPS.length ? "Done, next step" : "Done, finish");

/** Asked before a recording ends early: with the bridge, ending it also cuts the app off from the laser. */
function stopping() {
  const app = esc(appName());
  return `<div class="box" role="alert"><h3 style="margin-top:0">Stop recording?</h3><p>${way() === "bridge" ? `<b>Wait until the laser is still.</b> Stopping also ends the connection between ${app} and the laser.` : "Wait until the laser is still."}</p><p>You can save or send what's been recorded so far.</p></div>`;
}

/** What to look at when no data comes. */
function quietHint() {
  const app = esc(appName()), listen = s.rec?.listen;
  return way() === "bridge"
    ? `Check that the laser's address in ${app} is 127.0.0.1${listen && listen !== 23 && laser().kind !== "ruida" ? `, port ${listen}` : ""}.`
    : `Quit ${app} completely and open it again, then connect.`;
}

/** What to put back in the app at the end. */
function undo() {
  if (way() !== "bridge") return "";
  const app = esc(appName());
  return `<div class="box"><b>Put ${app} back:</b> ${laser().kind === "serial" ? `go back to your usual laser. You can delete the 127.0.0.1 one.` : `change the laser's address back to <code>${esc(host())}</code>${port() !== "23" ? `, port <code>${esc(port())}</code>` : ""}.`}</div>`;
}

function live() {
  const n = (s.rec?.bytes ?? 0) - s.from;
  return n > 0 ? `<span class="dot on"></span>Recording: ${size(n)} in this step` : `<span class="dot"></span>Waiting for ${esc(appName())}…`;
}

async function step(i) {
  s.at = i; s.quiet = false; s.failing = false; s.stopping = false; s.comment = "";
  s.rec = await call("status"); s.from = s.rec.bytes;
  await call("mark", { step: `${i + 1}. ${STEPS[i].mark}` });
}

async function answer(a) {
  await run("", async () => {
    s.rec = await call("status");
    // a step gone back to keeps what it had
    const seen = Math.max(0, s.rec.bytes - s.from) + (s.answers[s.at]?.seen ?? 0);
    if (a === "worked" && !seen) { s.quiet = true; return; }
    s.answers[s.at] = { answer: a === "anyway" ? "worked" : a, seen, comment: s.comment.trim() };
    if (s.at + 1 < STEPS.length) return step(s.at + 1);
    s.busy = "Finishing…"; draw();
    s.text = await call("stop");
    s.page = "send";
  });
}

/** End the recording early. With nothing recorded there's nothing to keep: back to Get ready. */
async function endEarly() {
  s.rec = await call("status");
  const seen = Math.max(0, s.rec.bytes - s.from);
  s.stopping = s.failing = s.quiet = false;
  if (!s.rec.bytes) {
    await call("cancel");
    Object.assign(s, { page: "setup", rec: null, answers: [] });
    return;
  }
  const had = s.answers[s.at];
  if (seen || had) s.answers[s.at] = { answer: had?.answer ?? "skipped", comment: had?.comment || "The recording was stopped in this step.", seen: seen + (had?.seen ?? 0) };
  s.text = await call("stop");
  s.page = "send";
}

function report() {
  return {
    laser: { name: s.model.trim(), controller: { serial: "grbl", grbl: "grbl", ruida: "ruida", xtool: "xtool" }[laser().kind] ?? "unknown" },
    app: appName(),
    connection: { kind: laser().kind === "serial" ? "USB" : "Network", link: `${laser().kind === "serial" ? "USB" : "Network"}, ${way()}` },
    steps: STEPS.map((x, i) => ({ id: x.id, title: x.title, answer: s.answers[i]?.answer ?? "skipped", comment: s.answers[i]?.comment, seen: [s.answers[i]?.seen ? `${size(s.answers[i].seen)} recorded` : "nothing recorded"] })),
    note: s.note.trim() || undefined,
    contact: s.contact.trim() || undefined,
  };
}

const find = () => run("", async () => {
  s.found = null; s.pick = null; draw();
  s.found = await call("find");
  if (s.found.length === 1) pick(s.found[0]);
}).then(() => { s.found ??= []; draw(); });

function pick(f) {
  s.pick = f; s.manual = false; s.listen = false;
  if (f.kind === "xtool") { s.app = "xTool Studio"; s.model ||= f.name; }
}

const DO = {
  find,
  pick: (b) => { pick(s.found[+b.dataset.i]); draw(); },
  manual: () => { s.manual = true; s.pick = null; s.listen = false; draw(); $("address")?.focus(); },
  setup: () => { s.page = "setup"; s.error = ""; draw(); },
  back: () => { s.page = "laser"; s.error = ""; draw(); },
  listen: () => { s.listen = !s.listen; draw(); },
  start: () => run("Starting…", async () => {
    s.answers = []; s.saved = false; s.sent = null;
    await call("start", { laser: laser(), listen: s.listen });
    await step(0);
    s.page = "steps";
  }),
  worked: () => answer("worked"),
  anyway: () => answer("anyway"),
  // ask first only when something is recorded: then the app may be running the laser
  askStop: () => { if (s.rec?.bytes) { s.stopping = true; draw(); } else return DO.stopNow(); },
  keep: () => { s.stopping = false; draw(); },
  stopNow: () => run("Stopping…", endEarly),
  stepBack: () => (s.at ? run("", () => step(s.at - 1)) : DO.askStop()),
  skip: () => answer("skipped"),
  fail: () => { s.failing = true; s.quiet = false; draw(); $("comment").focus(); },
  unfail: () => { s.failing = false; draw(); },
  failed: () => answer("failed"),
  save: () => run("", async () => { s.saved = (await call("save", { report: report() })) || s.saved; }),
  send: () => run("Sending…", async () => { s.sent = await call("send", { report: report() }); }),
  show: () => run("", () => call("show", { url: s.sent.issue })),
  again: () => run("", async () => {
    await call("cancel");
    Object.assign(s, { page: "laser", rec: null, answers: [], text: "", note: "", saved: false, sent: null });
    find();
  }),
};

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-do]");
  if (b && !b.disabled) DO[b.dataset.do](b);
});
document.addEventListener("input", (e) => {
  const k = e.target.dataset?.set;
  if (!k) return;
  s[k] = e.target.value;
  if (k === "kind" && s.kind === "xtool") s.app = "xTool Studio";
  // typing only wakes the Next button; a choice can change the page
  if (e.target.tagName === "SELECT") draw();
  else if (s.page === "laser") document.querySelector('[data-do="setup"]').disabled = !ready();
});
// what's being recorded, while the checklist is open
setInterval(async () => {
  if (s.page !== "steps" || s.busy) return;
  try { s.rec = await call("status"); } catch { return; }
  if (s.quiet && s.rec.bytes > s.from) { s.quiet = false; draw(); }
  else if ($("live")) $("live").innerHTML = live();
}, 700);

draw();
find();
