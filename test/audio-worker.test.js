/**
 * Tes pitch shifter AudioWorklet (tanpa dependency, tanpa browser).
 * Jalankan: node test/audio-worker.test.js
 *
 * Mengambil kode processor langsung dari <script id="audio-worker"> di index.html
 * (sumber yang benar-benar dipakai runtime), lalu memberi sinyal vokal sintetis
 * dan memeriksa frekuensi output mendekati target preset.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const match = html.match(/<script id="audio-worker"[^>]*>([\s\S]*?)<\/script>/);
if (!match) {
  console.error("GAGAL: <script id=\"audio-worker\"> tidak ditemukan di index.html");
  process.exit(1);
}

// Kode worker memakai `class VoiceProcessor extends AudioWorkletProcessor`,
// jadi base global cukup disediakan lewat shim di bawah.
const code = match[1];

let Processor = null;
const sandbox = {
  registerProcessor: (name, cls) => { Processor = cls; },
  Float32Array, Math, console,
};
vm.createContext(sandbox);
vm.runInContext("globalThis.AudioWorkletProcessor = class { constructor() { this.port = { onmessage: null }; } };", sandbox);
vm.runInContext(code, sandbox);
if (typeof Processor !== "function") {
  console.error("GAGAL: processor tidak terdaftar");
  process.exit(1);
}

const SR = 48000;
const N = SR * 2;

// Estimasi f0 via autokorelasi pada 8192 sampel terakhir.
function estimateF0(sig) {
  const win = 8192, start = sig.length - win - 1;
  const x = sig.subarray(start, start + win);
  const lo = Math.floor(SR / 500), hi = Math.floor(SR / 70);
  let best = -1, bestLag = 0;
  for (let lag = lo; lag <= hi; lag++) {
    let r = 0, e = 0;
    for (let i = 0; i < win - lag; i++) { r += x[i] * x[i + lag]; e += x[i + lag] * x[i + lag]; }
    const n = r / Math.sqrt(e + 1e-9);
    if (n > best) { best = n; bestLag = lag; }
  }
  return SR / bestLag;
}

// Sinyal mirip vokal: tumpukan harmonik dengan amplitudo menurun.
function voice(base, len) {
  const a = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    let s = 0;
    for (let h = 1; h <= 10; h++) s += (1 / h) * Math.sin((2 * Math.PI * base * h * i) / SR + h * 0.7);
    a[i] = 0.25 * s;
  }
  return a;
}

function run(pf, gains, input) {
  const proc = new Processor();
  proc.port.onmessage({ data: { pitchFactor: pf, ...gains } });
  const out = new Float32Array(N);
  for (let off = 0; off < N; off += 128) {
    const block = input.subarray(off, Math.min(off + 128, N));
    const ob = [new Float32Array(block.length)];
    proc.process([[block]], [ob]);
    out.set(ob[0], off);
  }
  return out;
}

const cases = [
  { label: "normal", pf: 1.0, gains: {}, ratio: 1.0 },
  { label: "MALE", pf: 0.85, gains: { bodyGain: 1.5, scoopGain: -2.0, formantGain: 1.0 }, ratio: 0.85 },
  { label: "FEMALE", pf: 1.34, gains: { bodyGain: 1.5, scoopGain: -3.5, formantGain: 3.5, sparkleGain: 2.5, airGain: 2.0 }, ratio: 1.34 },
];

let pass = 0, fail = 0;
for (const base of [110, 150, 220]) {
  const input = voice(base, N);
  for (const c of cases) {
    const out = run(c.pf, c.gains, input);
    const got = estimateF0(out);
    const target = base * c.ratio;
    let peak = 0;
    for (let i = SR; i < N; i++) peak = Math.max(peak, Math.abs(out[i]));
    const pitchOk = Math.abs(got - target) / target < 0.06;
    const noClip = peak < 1.0;
    const ok = pitchOk && noClip;
    ok ? pass++ : fail++;
    console.log(
      `${ok ? "PASS" : "FAIL"}  ${c.label.padEnd(6)} base=${String(base).padStart(3)}Hz  ` +
      `target=${target.toFixed(0)}Hz  got=${got.toFixed(1)}Hz  peak=${peak.toFixed(2)}`
    );
  }
}

// Pastikan salinan js/audio-worker.js tidak menyimpang dari inline (kecuali komentar header).
const fileSrc = fs.readFileSync(path.join(root, "js", "audio-worker.js"), "utf8");
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "").replace(/\s+/g, "");
if (stripComments(fileSrc) !== stripComments(match[1])) {
  console.log("FAIL  js/audio-worker.js berbeda dari salinan inline di index.html");
  fail++;
} else {
  console.log("PASS  js/audio-worker.js sinkron dengan inline");
  pass++;
}

console.log(`\n${pass} pass, ${fail} fail`);
process.exit(fail === 0 ? 0 : 1);
