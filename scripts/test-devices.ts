// Checks PiLight's laser device files (devices/<id>/, docs/PIDEV.md) and the .pidev loader:
//   - every device passes the schema and its driver's checks, with no warnings;
//   - a device that stands for a built-in catalog laser sets up exactly the same laser (every power) and brings
//     the same notes, materials, camera data and Laser Settings pages;
//   - a .pidev zip reads the same as its folder, and bad devices and G-code templates are refused.
// Run with `npm run test-devices` (bundled by esbuild, run by node; the built-in profiles come from Rust).
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { LASER_CATALOG, addDevice, fromCatalog, type CatalogModel } from "../src/lib/laserCatalog";
import { heldToRanges, layerFieldsFor } from "../src/lib/pidev/layerFields";
import { makeLayer } from "../src/lib/store";
import { checkDevice, deviceModels, readPidev, templateProblems, type Device } from "../src/lib/pidev/load";
import type { Machine } from "../src/lib/types";

let failed = 0;
const ok = (cond: boolean, what: string) => {
  if (!cond) {
    failed++;
    console.log(`✗ ${what}`);
  }
};
/** JSON-equal, undefined and missing alike (as when saved) */
const same = (a: unknown, b: unknown) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b));
function sortKeys(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(sortKeys);
  if (x && typeof x === "object") return Object.fromEntries(Object.keys(x).sort().filter((k) => (x as never)[k] !== undefined).map((k) => [k, sortKeys((x as never)[k])]));
  return x;
}
function firstDiff(a: unknown, b: unknown, at = ""): string {
  if (same(a, b)) return "";
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a)) {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const d = firstDiff((a as never)[k], (b as never)[k], `${at}.${k}`);
      if (d) return d;
    }
  }
  return `${at}: ${JSON.stringify(a)?.slice(0, 80)} ≠ ${JSON.stringify(b)?.slice(0, 80)}`;
}

const root = new URL("..", import.meta.url).pathname;
const profiles: Machine[] = JSON.parse(execFileSync("cargo", ["run", "-q", "-p", "pilight-core", "--example", "presets_json"], { cwd: root, encoding: "utf8" }));

// ---- the shipped device folders
const files = (dir: string): string[] => readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? files(join(dir, f)) : [join(dir, f)]));
const folderDevice = (dir: string): Device => ({
  json: JSON.parse(readFileSync(join(dir, "device.json"), "utf8")),
  read: (p) => {
    try { return JSON.parse(readFileSync(join(dir, p), "utf8")); } catch { return undefined; }
  },
  source: "shipped",
});
const devDir = join(root, "devices");
const dirs = readdirSync(devDir).filter((d) => statSync(join(devDir, d)).isDirectory());
let compared = 0;
for (const d of dirs) {
  const dev = folderDevice(join(devDir, d));
  ok(dev.json.id === d, `${d}: the folder is named after the device's id (${dev.json.id})`);
  const c = checkDevice(dev);
  ok(c.errors.length === 0, `${d}: ${c.errors.join("; ")}`);
  ok(c.warnings.length === 0, `${d}: warnings: ${c.warnings.join("; ")}`);
  if (c.errors.length) continue;
  const { maker, models } = deviceModels(dev);
  for (const m of models) {
    const built: CatalogModel | undefined = LASER_CATALOG.find((x) => x.maker === maker)?.models.find((x) => x.model === m.model);
    if (!built) continue;
    compared++;
    for (const w of built.powers.length ? built.powers : [undefined]) {
      const a = fromCatalog(profiles, maker, built, w);
      const b = fromCatalog(profiles, maker, m, w);
      ok(!!b?.device && b.device.id === dev.json.id, `${maker} ${m.model}: the laser remembers its device`);
      if (b) delete b.device;
      ok(!!a && !!b, `${maker} ${m.model}: base profile ${m.base} exists`);
      ok(same(a, b), `${maker} ${m.model} ${w ?? ""} W sets up the same laser: ${firstDiff(a, b)}`);
    }
    for (const k of ["powers", "note", "verified", "group", "variant", "makerMaterials", "xtool", "pages"] as const)
      ok(same(built[k], m[k]), `${maker} ${m.model}: same ${k}: ${firstDiff(built[k], m[k])}`);
  }
}
ok(compared >= 5, `the devices stand for built-in lasers (${compared} compared)`);

// ---- a .pidev (zip) reads the same as its folder
function zip(entries: [string, Uint8Array][]): Uint8Array {
  // stored (uncompressed) entries: enough to test the reader
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let off = 0;
  const crc = (b: Uint8Array) => {
    let c = ~0;
    for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
    return ~c >>> 0;
  };
  for (const [name, data] of entries) {
    const nm = new TextEncoder().encode(name);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint32(14, crc(data), true);
    h.setUint32(18, data.length, true); h.setUint32(22, data.length, true); h.setUint16(26, nm.length, true);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint32(16, crc(data), true);
    c.setUint32(20, data.length, true); c.setUint32(24, data.length, true); c.setUint16(28, nm.length, true); c.setUint32(42, off, true);
    parts.push(new Uint8Array(h.buffer), nm, data);
    central.push(new Uint8Array(c.buffer), nm);
    off += 30 + nm.length + data.length;
  }
  const cdSize = central.reduce((s, p) => s + p.length, 0);
  const e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, entries.length, true); e.setUint16(10, entries.length, true);
  e.setUint32(12, cdSize, true); e.setUint32(16, off, true);
  const all = [...parts, ...central, new Uint8Array(e.buffer)];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let p = 0;
  for (const a of all) { out.set(a, p); p += a.length; }
  return out;
}
const titanDir = join(devDir, "com.commarker.titan1");
const titanZip = zip(files(titanDir).map((f) => [relative(titanDir, f), readFileSync(f)]));
const fromZip = await readPidev(titanZip, "titan1.pidev");
ok(checkDevice(fromZip).errors.length === 0, "the Titan 1 as a .pidev passes its checks");
ok(same(deviceModels(fromZip).models.map((m) => ({ ...m, device: undefined })), deviceModels(folderDevice(titanDir)).models.map((m) => ({ ...m, device: undefined }))), "the Titan 1 reads the same from a .pidev as from its folder");
const refuses = async (bytes: Uint8Array, what: string) => {
  try { await readPidev(bytes, "x.pidev"); ok(false, `refuses ${what}`); } catch { /* refused */ }
};
const enc = (s: string) => new TextEncoder().encode(s);
await refuses(enc("{}"), "a file that isn't a zip");
await refuses(zip([["readme.txt", enc("hi")]]), "a zip without device.json");
await refuses(zip([["device.json", enc("{}")], ["../evil.json", enc("{}")]]), "a path outside the package");

// ---- bad devices are refused, with reasons
const ortur = folderDevice(join(devDir, "com.ortur.aufero2-s2"));
const bad = (change: (j: any) => void, expect: RegExp, what: string) => {
  const j = structuredClone(ortur.json);
  change(j);
  const c = checkDevice({ json: j, read: ortur.read });
  ok(c.errors.some((e) => expect.test(e)), `refuses ${what} (got: ${c.errors.join("; ") || "no errors"})`);
};
bad((j) => delete j.model, /model is missing/, "a device with no model");
bad((j) => (j.driver.id = "ruida"), /no "ruida" driver/, "a driver PiLight doesn't have");
bad((j) => (j.driver.minDriverVersion = 99), /newer PiLight/, "a device needing a newer driver");
bad((j) => (j.laser.kind = "fiber"), /doesn't drive fiber/, "a laser kind the driver can't drive");
bad((j) => (j.layerFields = { ranges: { power: { max: 150 } } }), /above the driver's 100/, "a range wider than the driver's");
bad((j) => (j.layerFields = { show: ["qPulse"] }), /no optional "qPulse"/, "a field the driver doesn't offer");
bad((j) => (j.driver.settings.maxRate = "fast"), /should be a number/, "a setting of the wrong type");
bad((j) => (j.connect = { start: "wifi", usb: {} }), /no wifi link/, "a start link it doesn't list");
bad((j) => (j.driver.settings.gcode = { start: "$32=1" }), /\$ commands/, "a G-code template with $ settings");
bad((j) => (j.id = "Not An Id"), /id .* right form/, "an id that isn't reverse-domain");
const x1 = folderDevice(join(devDir, "com.xtool.x1"));
const j = structuredClone(x1.json);
j.connect = { usb: {} };
j.driver.settings.profile = "x9";
const cx = checkDevice({ json: j, read: x1.read });
ok(cx.errors.some((e) => /profile should be one of/.test(e)), "refuses an xTool profile the driver doesn't have");

// ---- G-code templates (§6.2)
for (const t of ["M8", "M106 S{fan*2.55}", "G4 P0.5", "G0 Z-1 F600", "M62 P2", "M9 ; air off"]) ok(templateProblems(t).length === 0, `allows "${t}"`);
for (const t of ["$32=1", "$H", "G0 X10", "M3 S1000", "M500", "G10 L20 P1 X0"]) ok(templateProblems(t).length > 0, `refuses "${t}"`);

// ---- layer fields (§5): every catalog laser shows the same fields as the layer pane's old rules
const oldRules = (m: Machine) => {
  const galvo = m.motion === "galvo";
  const jcz = m.controller === "bjjcz";
  const twoSources = m.controller === "xtool" && m.family === "xtool-v2" && galvo && m.kind === "mopa";
  return {
    power: !m.fixedPower,
    frequency: jcz || galvo,
    qPulse: jcz || (galvo && (m.kind === "mopa" || (m.kind === "uv" && m.controller !== "xtool"))),
    laserSource: twoSources,
    airLevel: m.controller === "xtool" && m.family === "xtool-v2" && m.motion === "gantry",
    zOffset: !!m.zAxis,
    zStep: !!m.zAxis,
    wobble: galvo,
    sourceFirst: jcz,
    speedMax: galvo ? m.galvo?.maxSpeed || undefined : undefined,
    freq: jcz && m.galvo?.maxFreqKhz ? [m.galvo.minFreqKhz || 1, m.galvo.maxFreqKhz] : undefined,
  };
};
for (const d of dirs) addDevice(folderDevice(join(devDir, d)));
let lasers = 0;
for (const c of LASER_CATALOG)
  for (const model of c.models)
    for (const w of model.powers.length ? model.powers : [undefined]) {
      const m = fromCatalog(profiles, c.maker, model, w);
      if (!m) continue;
      lasers++;
      const f = layerFieldsFor(m);
      const o = oldRules(m);
      for (const k of ["power", "frequency", "qPulse", "laserSource", "airLevel", "zOffset", "zStep", "wobble"] as const)
        ok(f.has(k) === o[k], `${c.maker} ${model.model}: ${k} ${f.has(k) ? "shows" : "hidden"} (was ${o[k] ? "shown" : "hidden"})`);
      ok(f.sourceFirst === o.sourceFirst, `${c.maker} ${model.model}: frequency placement`);
      ok(f.range("speed").max === o.speedMax || (o.speedMax === undefined && f.range("speed").max === undefined), `${c.maker} ${model.model}: top speed ${f.range("speed").max} (was ${o.speedMax})`);
      if (o.freq) ok(f.range("frequency").min === o.freq[0] && f.range("frequency").max === o.freq[1], `${c.maker} ${model.model}: frequency ${f.range("frequency").min}–${f.range("frequency").max} (was ${o.freq.join("–")})`);
    }
ok(lasers > 200, `layer fields compared on every catalog laser (${lasers})`);

// ---- values outside a laser's range are held to it before sending
const titan = fromCatalog(profiles, "ComMarker", LASER_CATALOG.find((c) => c.maker === "ComMarker")!.models.find((x) => x.model === "Titan 1 (110 mm lens)")!, 60)!;
const L = makeLayer(0, { name: "Fast", speed: 25000, powerMax: 120, frequencyKhz: 5000, pulseNs: 200 });
const h = heldToRanges([L], titan);
ok(h.layers[0].speed === 10000 && h.layers[0].powerMax === 100 && h.layers[0].frequencyKhz === 4000 && h.layers[0].pulseNs === 200, `Titan 1: held to 10000 mm/s, 100 %, 4000 kHz (got ${h.layers[0].speed}, ${h.layers[0].powerMax}, ${h.layers[0].frequencyKhz})`);
ok(h.held.length === 3, `says which values were held (${h.held.join("; ")})`);
const fine = heldToRanges([makeLayer(0, { speed: 1000, powerMax: 50, frequencyKhz: 30 })], titan);
ok(fine.layers[0] === fine.layers[0] && fine.held.length === 0, "values in range are sent unchanged");
const diode = fromCatalog(profiles, "Ortur", LASER_CATALOG.find((c) => c.maker === "Ortur")!.models.find((x) => x.model === "Aufero 2 S2")!, 10)!;
ok(heldToRanges([makeLayer(0, { frequencyKhz: 99999 })], diode).held.length === 0, "fields a laser doesn't show aren't touched");

console.log(failed ? `${failed} check(s) failed` : `All device checks passed (${dirs.length} devices, ${compared} catalog lasers compared, layer fields on ${lasers} lasers).`);
process.exit(failed ? 1 : 0);
