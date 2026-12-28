"use strict";
/**
 * Thumbnail score: measures an image (YouTube video or a file on this Mac) with thumb_analyze.swift
 * (Apple Vision for faces and text, pixel statistics on a feed-sized copy) and grades it on visible rules.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

const SRC = path.join(__dirname, "thumb_analyze.swift");
const BIN = path.join(__dirname, "data", "bin", "thumb_analyze");
const run = (cmd, args, timeout = 60000) => new Promise((resolve, reject) =>
  execFile(cmd, args, { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => err ? reject(new Error((stderr || err.message).split("\n")[0])) : resolve(stdout)));

/** Pure: score out of 100 from the measurements, with per-check detail. */
function scoreThumb(m) {
  const pct = (x) => Math.round(x * 100) + "%";
  const checks = [
    { label: "Strong contrast (stands out in the feed)", pass: m.contrast >= 0.18, weight: 20, detail: `contrast ${m.contrast.toFixed(2)} (aim ≥ 0.18)` },
    { label: "Not too dark or washed out", pass: m.brightness >= 0.2 && m.brightness <= 0.75, weight: 10, detail: `brightness ${pct(m.brightness)}` },
    { label: "Colourful", pass: m.saturation >= 0.3, weight: 10, detail: `saturation ${pct(m.saturation)}` },
    { label: "Clean, not cluttered", pass: m.edgeDensity <= 0.3, weight: 15, detail: `busy-ness ${pct(m.edgeDensity)} (aim ≤ 30%)` },
    { label: "Has text", pass: m.textBlocks > 0, weight: 10, detail: m.text.length ? `“${m.text.slice(0, 4).join(" / ")}”` : "no text found" },
    { label: "Short text (1–6 words)", pass: m.words >= 1 && m.words <= 6, weight: 10, detail: `${m.words} words` },
    { label: "Text big enough for a phone (≥ 8% of the height)", pass: m.maxTextHeight >= 0.08, weight: 10, detail: m.maxTextHeight ? `largest line ${pct(m.maxTextHeight)} tall` : "—" },
    { label: "A clear face or subject close up", pass: m.largestFace >= 0.03, weight: 15, detail: m.faces ? `${m.faces} face(s), largest ${pct(m.largestFace)} of the image` : "no face found (fine for some gaming thumbnails)" },
  ];
  const score = checks.reduce((s, c) => s + (c.pass ? c.weight : 0), 0);
  return { score, grade: score >= 70 ? "green" : score >= 45 ? "yellow" : "red", checks };
}

async function ensureBinary() {
  if (process.platform !== "darwin") throw Object.assign(new Error("Thumbnail score needs a Mac (it uses Apple Vision)"), { code: "bad_request" });
  const stale = !fs.existsSync(BIN) || fs.statSync(BIN).mtimeMs < fs.statSync(SRC).mtimeMs;
  if (stale) { fs.mkdirSync(path.dirname(BIN), { recursive: true }); await run("swiftc", ["-O", SRC, "-o", BIN], 180000); }
}

/** A YouTube thumbnail, largest size first, saved to a temp file. */
async function download(videoId) {
  for (const size of ["maxresdefault", "sddefault", "hqdefault"]) {
    const res = await fetch(`https://i.ytimg.com/vi/${videoId}/${size}.jpg`);
    if (!res.ok) continue;
    const file = path.join(os.tmpdir(), `openiq-thumb-${videoId}-${size}.jpg`);
    fs.writeFileSync(file, Buffer.from(await res.arrayBuffer()));
    return { file, url: `https://i.ytimg.com/vi/${videoId}/${size}.jpg` };
  }
  throw Object.assign(new Error("no thumbnail found for that video"), { code: "not_found" });
}

function createThumbScore({ parseVideoId }) {
  /** input: a YouTube URL/id, or an absolute path to a .jpg/.png on this Mac. */
  async function score({ input }) {
    const s = String(input || "").trim();
    let file, imageUrl = null, temp = false;
    if (path.isAbsolute(s)) {
      if (!/\.(jpe?g|png|webp|heic)$/i.test(s) || !fs.existsSync(s)) throw Object.assign(new Error("give an existing .jpg / .png file"), { code: "bad_request" });
      file = s;
    } else {
      const id = parseVideoId(s);
      if (!id) throw Object.assign(new Error("paste a YouTube URL or a full image path"), { code: "bad_request" });
      ({ file, url: imageUrl } = await download(id)); temp = true;
    }
    await ensureBinary();
    try {
      const m = JSON.parse(await run(BIN, [file]));
      return { input: s, imageUrl, measurements: m, ...scoreThumb(m),
        method: "Measured on this Mac with Apple Vision (faces, text) and a 160×90 copy (contrast, colour, clutter). Weights are visible and editable in thumbscore.js." };
    } finally { if (temp) fs.rmSync(file, { force: true }); }
  }
  return { score };
}

module.exports = { createThumbScore, scoreThumb };
