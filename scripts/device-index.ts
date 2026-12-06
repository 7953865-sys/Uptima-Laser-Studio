// PiLight's online laser device index (docs/PIDEV.md §10.1), kept in a public repo (PiLight-devices):
//   packages/<id>-<version>.pidev   the packages
//   from.json                       who sent each package: { "<id>": { "kind": "manufacturer", "name": "ComMarker" } }
//                                   (left out: PiLight's own)
//   index.json, index.json.sig      the list PiLight reads, signed with PiLight's key
//
//   npm run -s device-index -- new-key <private key file>     make PiLight's key (once; keep the file private)
//   npm run -s device-index -- add <repo> <file.pidev>       put a package in (replaces older versions of it)
//   npm run -s device-index -- build <repo> <private key>    check every package, write and sign index.json
//   npm run -s device-index -- verify <repo> <public key>    check the signature and every package's checksum
//
// The private key never goes in a repo. Its public half goes in src-tauri/src/device_index.rs (INDEX_KEYS).
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { checkDevice, readPidev, versionsOf } from "../src/lib/pidev/load";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = any;

const fail = (why: string): never => {
  console.error(why);
  process.exit(1);
};

/** The raw 32-byte public key, in base64, as device_index.rs takes it. */
const rawPublic = (pem: string) => Buffer.from(createPublicKey(pem).export({ format: "jwk" }).x as string, "base64url").toString("base64");
const publicFromRaw = (b64: string) =>
  createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(b64, "base64").toString("base64url") }, format: "jwk" });

async function readPackage(path: string) {
  const bytes = new Uint8Array(readFileSync(path));
  const dev = await readPidev(bytes, basename(path));
  const c = checkDevice(dev);
  if (c.errors.length) fail(`${basename(path)} can't be listed:\n  ${c.errors.join("\n  ")}`);
  return { dev, bytes, warnings: c.warnings };
}

export async function buildIndex(repo: string): Promise<{ json: string; problems: string[] }> {
  const dir = join(repo, "packages");
  const from: Json = existsSync(join(repo, "from.json")) ? JSON.parse(readFileSync(join(repo, "from.json"), "utf8")) : {};
  const problems: string[] = [];
  const packages: Json[] = [];
  const seen = new Set<string>();
  for (const f of (existsSync(dir) ? readdirSync(dir) : []).filter((x) => x.endsWith(".pidev")).sort()) {
    const { dev, bytes, warnings } = await readPackage(join(dir, f));
    const j = dev.json;
    if (seen.has(j.id)) problems.push(`two packages are ${j.id}: keep only the newest`);
    seen.add(j.id);
    if (f !== `${j.id}-${j.version}.pidev`) problems.push(`packages/${f} should be named ${j.id}-${j.version}.pidev`);
    for (const w of warnings) problems.push(`${f}: ${w}`);
    const by = from[j.id];
    if (by !== undefined && !(by?.kind === "manufacturer" && typeof by.name === "string" && by.name)) problems.push(`from.json ${j.id}: should be { "kind": "manufacturer", "name": "…" }`);
    packages.push({
      id: j.id, manufacturer: j.manufacturer, model: j.model, version: j.version,
      kind: j.laser?.kind, motion: j.laser?.motion, driver: j.driver?.id,
      versions: versionsOf(j).map((v) => v.variant?.label).filter(Boolean),
      ...(typeof j.about === "string" && j.about ? { about: j.about } : {}),
      ...(j.verified ? { verified: true } : {}),
      from: by ?? { kind: "pilight" },
      file: `packages/${f}`, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex"),
    });
  }
  for (const id of Object.keys(from)) if (!seen.has(id)) problems.push(`from.json names ${id}, which has no package`);
  return { json: JSON.stringify({ format: 1, packages }, null, 2) + "\n", problems };
}

async function main() {
  const [cmd, a, b] = process.argv.slice(2);
  if (cmd === "new-key" && a) {
    if (existsSync(a)) fail(`${a} is already there; PiLight's key is made once.`);
    const { privateKey, publicKey } = generateKeyPairSync("ed25519");
    writeFileSync(a, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
    console.log(`Private key: ${a} (keep it private, and keep a copy somewhere safe)`);
    console.log(`Public key for INDEX_KEYS in src-tauri/src/device_index.rs:\n${rawPublic(publicKey.export({ format: "pem", type: "spki" }) as string)}`);
  } else if (cmd === "add" && a && b) {
    const { dev } = await readPackage(b);
    const j = dev.json;
    const dir = join(a, "packages");
    if (!existsSync(dir)) fail(`${dir} isn't there (is ${a} the device list's repo?)`);
    for (const f of readdirSync(dir)) if (f.startsWith(`${j.id}-`) && f.endsWith(".pidev")) unlinkSync(join(dir, f));
    copyFileSync(b, join(dir, `${j.id}-${j.version}.pidev`));
    console.log(`Added ${j.manufacturer} ${j.model} ${j.version} as packages/${j.id}-${j.version}.pidev. Run build to sign the list.`);
  } else if (cmd === "build" && a && b) {
    const { json, problems } = await buildIndex(a);
    if (problems.length) fail(`Not signed:\n  ${problems.join("\n  ")}`);
    const key = createPrivateKey(readFileSync(b, "utf8"));
    const bytes = Buffer.from(json);
    writeFileSync(join(a, "index.json"), bytes);
    writeFileSync(join(a, "index.json.sig"), sign(null, bytes, key).toString("base64") + "\n");
    console.log(`Signed index.json: ${JSON.parse(json).packages.length} package(s). Public key: ${rawPublic(createPublicKey(key).export({ format: "pem", type: "spki" }) as string)}`);
  } else if (cmd === "verify" && a && b) {
    const bytes = readFileSync(join(a, "index.json"));
    if (!verify(null, bytes, publicFromRaw(b), Buffer.from(readFileSync(join(a, "index.json.sig"), "utf8").trim(), "base64"))) fail("The signature doesn't match that key.");
    const idx = JSON.parse(bytes.toString("utf8"));
    for (const p of idx.packages) {
      const got = createHash("sha256").update(readFileSync(join(a, p.file))).digest("hex");
      if (got !== p.sha256) fail(`${p.file}: its checksum isn't the listed one`);
    }
    console.log(`index.json is signed by that key, and its ${idx.packages.length} package(s) match.`);
  } else {
    fail("Use: new-key <file> | add <repo> <file.pidev> | build <repo> <private key> | verify <repo> <public key>");
  }
}

if (process.argv[1]?.endsWith("device-index.mjs")) main();
