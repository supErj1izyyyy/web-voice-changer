/**
 * Jalankan tes pemutaran nyata di browser (headless Chrome/Edge via CDP).
 * Render EffectsEngine lewat OfflineAudioContext (Web Audio + AudioWorklet asli),
 * lalu simpan WAV ke test/out/ agar bisa didengarkan.
 *
 * Jalankan: node test/run-browser-test.js
 */
const http = require("http");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const ROOT = path.join(__dirname, "..");
const OUT_DIR = path.join(__dirname, "out");
const MIME = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css" };

function findChrome() {
  const candidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    path.join(process.env.LOCALAPPDATA || "", "Google\\Chrome\\Application\\chrome.exe"),
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return null;
}

function startServer() {
  const server = http.createServer((req, res) => {
    const urlPath = decodeURIComponent(req.url.split("?")[0]);
    const file = path.join(ROOT, urlPath);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); res.end("not found"); return;
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function getJson(url) {
  const res = await fetch(url);
  return res.json();
}

async function main() {
  const chrome = findChrome();
  if (!chrome) { console.error("Chrome/Edge tidak ditemukan"); process.exit(1); }

  const server = await startServer();
  const port = server.address().port;
  const pageUrl = `http://127.0.0.1:${port}/test/browser-render.html`;
  const dbgPort = 9333;

  const proc = spawn(chrome, [
    "--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check",
    "--autoplay-policy=no-user-gesture-required",
    `--remote-debugging-port=${dbgPort}`, `--user-data-dir=${path.join(OUT_DIR, ".chrome-profile")}`,
    pageUrl,
  ], { stdio: "ignore" });

  let target = null;
  for (let i = 0; i < 100 && !target; i++) {
    await sleep(100);
    try {
      const list = await getJson(`http://127.0.0.1:${dbgPort}/json/list`);
      target = list.find((t) => t.type === "page" && t.url.includes("browser-render.html"));
    } catch (e) {}
  }
  if (!target) { console.error("gagal membuka halaman di Chrome"); proc.kill(); server.close(); process.exit(1); }

  const ws = new WebSocket(target.webSocketDebuggerUrl);
  let nextId = 1;
  const pending = new Map();
  ws.addEventListener("message", (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); }
  });
  await new Promise((r, j) => { ws.addEventListener("open", r); ws.addEventListener("error", j); });
  const send = (method, params = {}) => new Promise((resolve) => {
    const id = nextId++;
    pending.set(id, resolve);
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send("Runtime.enable");
  await send("Page.enable");

  // Navigasi eksplisit supaya konteks stabil
  await send("Page.navigate", { url: pageUrl });

  // Poll __RESULT dengan evaluasi pendek berulang (lebih tahan reload)
  let value;
  for (let i = 0; i < 300; i++) {
    await sleep(200);
    const r = await send("Runtime.evaluate", {
      expression: "window.__RESULT ? JSON.stringify(window.__RESULT) : null",
      returnByValue: true,
    });
    const raw = r.result && r.result.result && r.result.result.value;
    if (raw) { value = JSON.parse(raw); break; }
  }

  ws.close();
  proc.kill();
  server.close();

  const value2 = value;
  if (!value2 || value2.error) {
    console.error("Tes browser gagal:", value2 ? value2.error : "timeout menunggu window.__RESULT");
    process.exit(1);
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });
  if (value2.diag) console.log("diag:", JSON.stringify(value2.diag));
  let fail = 0;
  console.log("\n== Offline render (Web Audio + AudioWorklet) ==");
  for (const r of value2.results) {
    if (!r.pass) fail++;
    console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.preset.padEnd(6)} base=${String(r.base).padStart(3)}Hz  target=${r.target}Hz  got=${r.got}Hz  peak=${r.peak}`);
  }
  if (value2.live) {
    console.log("\n== Pemutaran realtime (AudioContext + Analyser) ==");
    for (const r of value2.live) {
      if (!r.pass) fail++;
      console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.preset.padEnd(6)} target=${r.target}Hz  got=${r.got}Hz  peak=${r.peak}`);
    }
  }
  if (value2.smoke) {
    console.log("\n== Smoke preset lain ==");
    for (const r of value2.smoke) {
      if (!r.pass) fail++;
      console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.preset.padEnd(8)} ${r.error ? "error=" + r.error : "peak=" + r.peak}`);
    }
  }
  for (const [name, b64] of Object.entries(value2.wavs)) {
    const file = path.join(OUT_DIR, `${name}-150hz.wav`);
    fs.writeFileSync(file, Buffer.from(b64, "base64"));
    console.log(`WAV: ${path.relative(ROOT, file)}`);
  }
  const total = value2.results.length + (value2.live ? value2.live.length : 0) + (value2.smoke ? value2.smoke.length : 0);
  console.log(`\n${total - fail} pass, ${fail} fail (diproses di browser asli)`);
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); process.exit(1); });
