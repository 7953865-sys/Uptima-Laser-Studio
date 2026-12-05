// PiLight report relay: PiLight's laser test posts its report here; the relay files it on GitHub as the
// "PiLight Reports" GitHub App, so testers need no GitHub account. The public issue (PiLight-issues) gets
// the summary; the full log and the tester's email go only into the private repo (PiLight-reports).
// Free Cloudflare Workers plan; nothing is stored here. Setup: relay/README.md.
import { feedbackBody, feedbackTitle, labels, laserBody, laserLabels, laserTitle, privateBody, publicBody, title, worksBody, worksLabels, worksLine, worksPrivateBody, worksTitle } from "./issue.js";

const MAX_BYTES = 10 * 1024 * 1024;
const GH = "https://api.github.com";

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/") return json({ ok: true, service: "PiLight report relay" });
    // setup check: signs in as the GitHub App and reads both repos; files nothing
    if (req.method === "GET" && url.pathname === "/check") {
      try {
        const { token, permissions } = await installationToken(env, true);
        const repos = {};
        for (const name of [env.PUBLIC_REPO, env.PRIVATE_REPO]) {
          const r = await github(token, `/repos/${env.OWNER}/${name}`).catch((e) => ({ error: e.message }));
          repos[name] = r.error ? r.error : r.permissions ? "ok" : "reachable";
        }
        return json({ ok: Object.values(repos).every((v) => v === "ok" || v === "reachable"), repos, permissions });
      } catch (e) {
        return json({ ok: false, error: String(e.message ?? e) }, 502);
      }
    }
    if (req.method !== "POST" || url.pathname !== "/report") return json({ error: "not found" }, 404);
    if (!req.headers.get("x-pilight")) return json({ error: "PiLight only" }, 400);
    if (env.LIMIT) {
      const { success } = await env.LIMIT.limit({ key: req.headers.get("cf-connecting-ip") ?? "?" });
      if (!success) return json({ error: "Too many reports from here just now. Try again in a minute." }, 429);
    }
    if (Number(req.headers.get("content-length") ?? 0) > MAX_BYTES) return json({ error: "The report is too big." }, 413);
    let body;
    try {
      body = await req.json();
    } catch {
      return json({ error: "The report wasn't readable." }, 400);
    }
    const r = body?.report;
    // "This laser works": an unverified catalog laser confirmed by its owner
    if (r?.kind === "laser-works") {
      if (typeof r.maker !== "string" || typeof r.model !== "string" || !r.maker || !r.model) return json({ error: "Which laser works?" }, 400);
      try {
        return json(await fileWorks(env, r));
      } catch (e) {
        console.log("relay failed", String(e));
        return json({ error: `The report couldn't be sent: ${e.message ?? e}` }, 502);
      }
    }
    // Help ▸ Send Feedback: a message (and a contact, if given), filed only in the private repo
    if (r?.kind === "feedback") {
      if (typeof r.message !== "string" || !r.message.trim()) return json({ error: "There's no message to send." }, 400);
      try {
        return json(await fileFeedback(env, r));
      } catch (e) {
        console.log("relay failed", String(e));
        return json({ error: `The feedback couldn't be sent: ${e.message ?? e}` }, 502);
      }
    }
    // Share This Laser: a configured laser's settings, for the Manufacturer / Model list
    if (r?.kind === "laser-profile") {
      if (!r.profile || typeof r.profile !== "object" || !r.profile.machine) return json({ error: "That isn't a PiLight laser." }, 400);
      try {
        return json(await fileLaser(env, r));
      } catch (e) {
        console.log("relay failed", String(e));
        return json({ error: `The laser couldn't be sent: ${e.message ?? e}` }, 502);
      }
    }
    if (!r || r.kind !== "laser-test" || !Array.isArray(r.steps) || typeof body.log !== "string") {
      return json({ error: "That isn't a PiLight laser test report." }, 400);
    }
    try {
      return json(await file(env, r, body.log, body.recording, body.job));
    } catch (e) {
      console.log("relay failed", String(e));
      return json({ error: `The report couldn't be filed: ${e.message ?? e}` }, 502);
    }
  },
};

async function file(env, r, log, recording, job) {
  const token = await installationToken(env);
  const gh = (path, init = {}) => github(token, path, init);
  const { OWNER, PUBLIC_REPO, PRIVATE_REPO } = env;
  const id = `${new Date().toISOString().slice(0, 10)}-${crypto.randomUUID().slice(0, 8)}`;
  const dir = `reports/${id}`;

  // 1. the private files: the report (with the email) and the full log
  const report = JSON.stringify(r, null, 2);
  await gh(`/repos/${OWNER}/${PRIVATE_REPO}/contents/${dir}/report.json`, { method: "PUT", body: { message: `Laser test ${id}`, content: b64(report) } });
  await gh(`/repos/${OWNER}/${PRIVATE_REPO}/contents/${dir}/laser-test.log`, { method: "PUT", body: { message: `Laser test ${id} log`, content: b64(log) } });
  // the maker's app recorded by PiLight (private values blanked on the tester's computer): a zip, already base64
  const files = [`report.json`, `laser-test.log`];
  if (typeof recording === "string" && recording.length) {
    await gh(`/repos/${OWNER}/${PRIVATE_REPO}/contents/${dir}/maker-app-recording.zip`, { method: "PUT", body: { message: `Laser test ${id} recording`, content: recording } });
    files.push("maker-app-recording.zip");
  }
  // the last job the maker's app sent, fetched back from the laser (serial numbers blanked on the tester's computer)
  if (typeof job === "string" && job.length) {
    await gh(`/repos/${OWNER}/${PRIVATE_REPO}/contents/${dir}/maker-app-job.xf`, { method: "PUT", body: { message: `Laser test ${id} maker's job`, content: job } });
    files.push("maker-app-job.xf");
  }
  const folder = `https://github.com/${OWNER}/${PRIVATE_REPO}/tree/HEAD/${dir}`;

  // 2. the public issue
  const pub = await gh(`/repos/${OWNER}/${PUBLIC_REPO}/issues`, { method: "POST", body: { title: title(r), body: publicBody(r, `[${id}](${folder})`) } });
  // labels separately: a missing label mustn't lose the issue
  await gh(`/repos/${OWNER}/${PUBLIC_REPO}/issues/${pub.number}/labels`, { method: "POST", body: { labels: labels(r) } }).catch(() => {});

  // 3. the private issue (GitHub notifies the developer of it): contact and links
  await gh(`/repos/${OWNER}/${PRIVATE_REPO}/issues`, {
    method: "POST",
    body: { title: `${title(r)} (#${pub.number})`, body: privateBody(r, pub.html_url, files.map((f) => `${folder}/${f}`)) },
  });
  return { issue: pub.html_url, number: pub.number, id };
}

/** A shared laser: its settings file privately (ready to drop into PiLight's catalog folder), a public
 *  "New laser" issue with only the maker, model and type, and a private issue with the contact. */
async function fileLaser(env, r) {
  const token = await installationToken(env);
  const gh = (path, init = {}) => github(token, path, init);
  const { OWNER, PUBLIC_REPO, PRIVATE_REPO } = env;
  const id = `${new Date().toISOString().slice(0, 10)}-${crypto.randomUUID().slice(0, 8)}`;
  const dir = `lasers/${id}`;
  await gh(`/repos/${OWNER}/${PRIVATE_REPO}/contents/${dir}/laser.json`, { method: "PUT", body: { message: `Shared laser ${id}`, content: b64(JSON.stringify(r.profile, null, 2)) } });
  const file = `https://github.com/${OWNER}/${PRIVATE_REPO}/blob/HEAD/${dir}/laser.json`;
  const pub = await gh(`/repos/${OWNER}/${PUBLIC_REPO}/issues`, { method: "POST", body: { title: laserTitle(r), body: laserBody(r, `[${id}](${file})`) } });
  await gh(`/repos/${OWNER}/${PUBLIC_REPO}/issues/${pub.number}/labels`, { method: "POST", body: { labels: laserLabels(r) } }).catch(() => {});
  await gh(`/repos/${OWNER}/${PRIVATE_REPO}/issues`, { method: "POST", body: { title: `${laserTitle(r)} (#${pub.number})`, body: privateBody(r, pub.html_url, [file]) } });
  return { issue: pub.html_url, number: pub.number, id };
}

/** "This laser works": one public issue per model; later confirmations become comments on it. */
async function fileWorks(env, r) {
  const token = await installationToken(env);
  const gh = (path, init = {}) => github(token, path, init);
  const { OWNER, PUBLIC_REPO } = env;
  const t = worksTitle(r);
  const open = await gh(`/repos/${OWNER}/${PUBLIC_REPO}/issues?labels=laser-works&state=all&per_page=100`);
  const same = Array.isArray(open) ? open.find((i) => i.title === t && !i.pull_request) : null;
  let pub;
  if (same) {
    await gh(`/repos/${OWNER}/${PUBLIC_REPO}/issues/${same.number}/comments`, { method: "POST", body: { body: worksLine(r) } });
    pub = same;
  } else {
    pub = await gh(`/repos/${OWNER}/${PUBLIC_REPO}/issues`, { method: "POST", body: { title: t, body: worksBody(r) } });
    await gh(`/repos/${OWNER}/${PUBLIC_REPO}/issues/${pub.number}/labels`, { method: "POST", body: { labels: worksLabels(r) } }).catch(() => {});
  }
  // what the owner wrote, and their contact, stay private (GitHub notifies the developer of the private issue)
  if ((typeof r.comment === "string" && r.comment.trim()) || (typeof r.contact === "string" && r.contact.trim())) {
    await gh(`/repos/${OWNER}/${env.PRIVATE_REPO}/issues`, { method: "POST", body: { title: `${t} (#${pub.number}): comments`, body: worksPrivateBody(r, pub.html_url) } });
  }
  return { issue: pub.html_url, number: pub.number };
}

/** Help ▸ Send Feedback: one private issue; nothing public. */
async function fileFeedback(env, r) {
  const token = await installationToken(env);
  const priv = await github(token, `/repos/${env.OWNER}/${env.PRIVATE_REPO}/issues`, { method: "POST", body: { title: feedbackTitle(r), body: feedbackBody(r) } });
  await github(token, `/repos/${env.OWNER}/${env.PRIVATE_REPO}/issues/${priv.number}/labels`, { method: "POST", body: { labels: ["feedback"] } }).catch(() => {});
  return { issue: priv.html_url, number: priv.number };
}

// ------------------------------------------------------------------ GitHub App sign-in

async function installationToken(env, full = false) {
  if (!env.APP_ID || !env.APP_KEY) throw new Error("the relay isn't set up yet (APP_ID / APP_KEY)");
  const jwt = await appJwt(env.APP_ID, env.APP_KEY);
  const inst = await github(jwt, `/repos/${env.OWNER}/${env.PUBLIC_REPO}/installation`, {}, "Bearer");
  const tok = await github(jwt, `/app/installations/${inst.id}/access_tokens`, { method: "POST" }, "Bearer");
  return full ? tok : tok.token;
}

async function github(token, path, init = {}, scheme = "token") {
  const res = await fetch(GH + path, {
    method: init.method ?? "GET",
    headers: {
      authorization: `${scheme} ${token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "pilight-report-relay",
      ...(init.body ? { "content-type": "application/json" } : {}),
    },
    body: init.body ? JSON.stringify(init.body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`GitHub ${res.status} on ${path}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

/** A GitHub App JWT (RS256), signed with the App's private key (the PEM GitHub gives: PKCS#1, or PKCS#8). */
async function appJwt(appId, pem) {
  const now = Math.floor(Date.now() / 1000);
  const enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const data = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({ iat: now - 60, exp: now + 540, iss: String(appId) })}`;
  const key = await crypto.subtle.importKey("pkcs8", pkcs8(pem), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(data));
  return `${data}.${b64url(new Uint8Array(sig))}`;
}

/** PEM → PKCS#8 DER. GitHub's keys are PKCS#1 ("RSA PRIVATE KEY"); those are wrapped in the PKCS#8 envelope. */
export function pkcs8(pem) {
  const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")), (c) => c.charCodeAt(0));
  if (!/BEGIN RSA PRIVATE KEY/.test(pem)) return der;
  const algo = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  const octet = [0x04, ...derLen(der.length), ...der];
  const inner = [0x02, 0x01, 0x00, ...algo, ...octet];
  return new Uint8Array([0x30, ...derLen(inner.length), ...inner]);
}

function derLen(n) {
  if (n < 0x80) return [n];
  const bytes = [];
  while (n > 0) { bytes.unshift(n & 0xff); n >>= 8; }
  return [0x80 | bytes.length, ...bytes];
}

function b64url(bytes) {
  return b64bytes(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64bytes(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

const b64 = (text) => b64bytes(new TextEncoder().encode(text));

function json(o, status = 200) {
  return new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
}
