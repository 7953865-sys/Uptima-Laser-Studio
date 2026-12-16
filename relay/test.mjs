// Offline test: node relay/test.mjs [report.json]. Fake GitHub; checks what each repo would get.
import { generateKeyPairSync } from "node:crypto";
import { readFileSync } from "node:fs";
import worker, { pkcs8 } from "./src/index.js";
import { labels, publicBody, title } from "./src/issue.js";

const assert = (c, m) => { if (!c) { console.error("FAIL:", m); process.exit(1); } };
const r = process.argv[2] ? JSON.parse(readFileSync(process.argv[2], "utf8")) : {
  kind: "laser-test", pilight: "0.2.0", computer: "macOS 27.2.1",
  laser: { maker: "xTool", model: "F2 Ultra", kind: "mopa", motion: "galvo", controller: "xtool", family: "xtool-v2", watts: 60, bed: [220, 220] },
  connection: { kind: "xtool-v2", link: "usb" },
  steps: [{ id: "connect", title: "Connect", answer: "worked", comment: "ping @someone <b>", seen: ["Test link: ok"] }, { id: "camera", title: "Camera", answer: "failed", comment: "", seen: [] }],
  settings: { power: 10, speed: 200, thickness: null }, measured: 5.7, contact: "tester@example.com", note: "all | good",
};
r.contact = "tester@example.com";

// 1. text
const body = publicBody(r, "[id](link)");
assert(!body.includes("tester@example.com"), "email in public issue");
assert(!/@someone/.test(body), "@mention not defused");
assert(!body.includes("<b>"), "HTML not escaped");
console.log("TITLE:", title(r), "\nLABELS:", labels(r).join(", "), "\n---\n" + body + "\n---");

// 2. key: GitHub's PKCS#1 PEM wraps into PKCS#8 that WebCrypto accepts
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs1", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });
await crypto.subtle.importKey("pkcs8", pkcs8(privateKey), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);

// 3. the whole flow against a fake GitHub
const calls = [];
globalThis.fetch = async (url, init) => {
  const path = url.replace("https://api.github.com", "");
  calls.push({ path, method: init.method, body: init.body ? JSON.parse(init.body) : null, auth: init.headers.authorization.split(" ")[0] });
  const ok = (o) => new Response(JSON.stringify(o), { status: 200 });
  if (path.endsWith("/installation")) return ok({ id: 42 });
  if (path.endsWith("/access_tokens")) return ok({ token: "inst-token" });
  if (path.endsWith("/PiLight/issues")) return ok({ number: 7, html_url: "https://github.com/x/PiLight/issues/7" });
  return ok({});
};
const env = { OWNER: "stevemakeseverything", PUBLIC_REPO: "PiLight", PRIVATE_REPO: "PiLight-reports", APP_ID: "123", APP_KEY: privateKey };
const req = new Request("https://relay/report", { method: "POST", headers: { "x-pilight": "0.2.0" }, body: JSON.stringify({ report: { ...r, jobFetched: true }, log: "line 1\n← reply ✓\n", job: Buffer.from("xf bytes").toString("base64") }) });
const res = await worker.fetch(req, env);
const out = await res.json();
console.log("RESULT:", res.status, out);
assert(res.status === 200 && out.number === 7, "flow failed");
for (const c of calls) console.log(c.method ?? "GET", c.path);
const pub = calls.find((c) => c.path.endsWith("/PiLight/issues"));
assert(!JSON.stringify(pub.body).includes("tester@example.com"), "email reached the public repo");
const priv = calls.find((c) => c.path.endsWith("/PiLight-reports/issues"));
assert(priv.body.body.includes("tester@example.com"), "email missing from the private issue");
const logPut = calls.find((c) => c.path.endsWith("laser-test.log"));
assert(Buffer.from(logPut.body.content, "base64").toString() === "line 1\n← reply ✓\n", "log not stored intact");
assert(calls.every((c) => !c.path.includes("/PiLight/contents")), "files written to the public repo");
const jobPut = calls.find((c) => c.path.endsWith("PiLight-reports/contents/" + c.path.split("/contents/")[1]) && c.path.endsWith("maker-app-job.xf"));
assert(jobPut && Buffer.from(jobPut.body.content, "base64").toString() === "xf bytes", "maker's job not stored privately");
assert(pub.body.body.includes("Fetched from the laser"), "public issue doesn't mention the fetched job");
// refused: not PiLight, wrong shape
assert((await worker.fetch(new Request("https://relay/report", { method: "POST", body: "{}" }), env)).status === 400, "no header accepted");
assert((await worker.fetch(new Request("https://relay/report", { method: "POST", headers: { "x-pilight": "1" }, body: "{}" }), env)).status === 400, "bad shape accepted");
// 4. Share This Laser
calls.length = 0;
const shared = {
  kind: "laser-profile", pilight: "0.5.0", computer: "Windows 11", contact: "maker@example.com", note: "set up from the USB stick @all",
  profile: { format: 1, maker: "Acme", model: "Fiber 30", powers: [30], usb: { vid: 0x9588, pid: 0x9899, maker: "BJJCZ", product: "USBLMCV4" }, lensCorrections: "jcz11.cor, 110 mm field", materials: [{ material: "Steel", thickness: null, operation: "Mark", settings: { speed: 1000 }, notes: "", tested: true }], machine: { controller: "bjjcz", kind: "fiber", motion: "galvo", watts: 30, bedW: 110, bedH: 110, connKind: "usb-galvo", galvo: { fieldSize: 120 } } },
};
const res2 = await worker.fetch(new Request("https://relay/report", { method: "POST", headers: { "x-pilight": "0.5.0" }, body: JSON.stringify({ report: shared }) }), env);
const out2 = await res2.json();
assert(res2.status === 200 && out2.number === 7, "laser share failed: " + JSON.stringify(out2));
const lpub = calls.find((c) => c.path.endsWith("/PiLight/issues"));
assert(lpub.body.title === "New laser: Acme Fiber 30", "laser title: " + lpub.body.title);
assert(!JSON.stringify(lpub.body).includes("maker@example.com") && !JSON.stringify(lpub.body).includes("fieldSize"), "private things in the public laser issue");
assert(lpub.body.body.includes("9588:9899") && !/@all/.test(lpub.body.body) && lpub.body.body.includes("| Material settings | 1 "), "laser body");
const lfile = calls.find((c) => c.path.includes("/PiLight-reports/contents/lasers/") && c.path.endsWith("laser.json"));
assert(lfile && JSON.parse(Buffer.from(lfile.body.content, "base64").toString()).machine.galvo.fieldSize === 120, "laser file not stored privately");
assert(calls.find((c) => c.path.endsWith("/PiLight-reports/issues")).body.body.includes("maker@example.com"), "contact missing from the private laser issue");
assert((await worker.fetch(new Request("https://relay/report", { method: "POST", headers: { "x-pilight": "1" }, body: JSON.stringify({ report: { kind: "laser-profile" } }) }), env)).status === 400, "empty laser accepted");
// 5. "This laser works": a new model opens one issue; the next confirmation of it is a comment
calls.length = 0;
const works = { kind: "laser-works", pilight: "0.8.0", computer: "macOS 27.2", maker: "Sculpfun", model: "S30 / S30 Pro", kind2: "x", controller: "grbl", connection: "serial", link: "usb", email: "nobody@example.com" };
const send = () => worker.fetch(new Request("https://relay/report", { method: "POST", headers: { "x-pilight": "0.8.0" }, body: JSON.stringify({ report: works }) }), env);
const res3 = await send();
assert(res3.status === 200 && (await res3.json()).number === 7, "works report failed");
const wpub = calls.find((c) => c.path.endsWith("/PiLight/issues") && c.method === "POST");
assert(wpub.body.title === "Works: Sculpfun S30 / S30 Pro", "works title: " + wpub.body.title);
assert(wpub.body.body.includes("connected by serial / usb") && !JSON.stringify(wpub.body).includes("nobody@example.com"), "works body");
assert(calls.every((c) => !c.path.includes("PiLight-reports")), "works report touched the private repo");
const fake = globalThis.fetch;
calls.length = 0;
globalThis.fetch = async (url, init) => {
  if (url.includes("labels=laser-works")) return new Response(JSON.stringify([{ number: 9, title: "Works: Sculpfun S30 / S30 Pro", html_url: "https://github.com/x/PiLight/issues/9" }]), { status: 200 });
  return fake(url, init);
};
const out4 = await (await send()).json();
assert(out4.number === 9, "second confirmation didn't go to the same issue");
assert(calls.some((c) => c.path.endsWith("/issues/9/comments")) && !calls.some((c) => c.path.endsWith("/PiLight/issues") && c.method === "POST"), "second confirmation opened a new issue");
globalThis.fetch = fake;
assert((await worker.fetch(new Request("https://relay/report", { method: "POST", headers: { "x-pilight": "1" }, body: JSON.stringify({ report: { kind: "laser-works" } }) }), env)).status === 400, "works without a model accepted");
// 6. "It works" with comments: the comments and contact go to a private issue, never the public one
calls.length = 0;
const res5 = await worker.fetch(new Request("https://relay/report", { method: "POST", headers: { "x-pilight": "0.8.0" }, body: JSON.stringify({ report: { ...works, comment: "Burned great @all", contact: "owner@example.com" } }) }), env);
assert(res5.status === 200, "works with comments failed");
const cpriv = calls.find((c) => c.path.endsWith("/PiLight-reports/issues"));
assert(cpriv && cpriv.body.body.includes("Burned great") && cpriv.body.body.includes("owner@example.com") && !/@all/.test(cpriv.body.body), "works comments not filed privately");
assert(calls.filter((c) => c.path.includes("/PiLight/")).every((c) => !JSON.stringify(c.body ?? "").includes("Burned great") && !JSON.stringify(c.body ?? "").includes("owner@example.com")), "works comments reached the public repo");
// 7. Send Feedback: private only
calls.length = 0;
const fb = { kind: "feedback", pilight: "0.8.0", computer: "Windows 11", laser: "Acmer P2", message: "Love the layout.\nWould like a dark theme toggle.", contact: "fan@example.com" };
const res6 = await worker.fetch(new Request("https://relay/report", { method: "POST", headers: { "x-pilight": "0.8.0" }, body: JSON.stringify({ report: fb }) }), env);
assert(res6.status === 200, "feedback failed");
assert(calls.every((c) => !c.path.includes("/PiLight/issues") || c.method !== "POST" ), "feedback opened a public issue");
const fpriv = calls.find((c) => c.path.endsWith("/PiLight-reports/issues"));
assert(fpriv.body.title === "Feedback: Love the layout." && fpriv.body.body.includes("fan@example.com") && fpriv.body.body.includes("Acmer P2"), "feedback issue: " + JSON.stringify(fpriv.body));
assert((await worker.fetch(new Request("https://relay/report", { method: "POST", headers: { "x-pilight": "1" }, body: JSON.stringify({ report: { kind: "feedback", message: "  " } }) }), env)).status === 400, "empty feedback accepted");
// 8. PiLight Recorder: another app running the laser
const recd = { kind: "laser-test", pilight: "Recorder 0.25.0", computer: "macOS 27.2.1", app: "LightBurn", recorded: true, laser: { name: "Ortur LM3", controller: "grbl" }, connection: { kind: "USB", link: "USB, bridge" }, contact: "fan@example.com",
  steps: [{ id: "connect", title: "Connect the laser", answer: "worked", seen: ["28 bytes recorded"] }, { id: "stop", title: "Run it, stop partway", answer: "skipped", seen: ["nothing recorded"] }] };
assert(title(recd) === "Recording: Ortur LM3 with LightBurn — 1 of 2 steps worked", "recorder title: " + title(recd));
assert(!/Test burn|undefined|fan@example/.test(publicBody(recd, "[id](link)")), "recorder body: " + publicBody(recd, "[id](link)"));
console.log("ALL OK");
