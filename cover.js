"use strict";
/**
 * Cover maker: reel covers (9:16) and YouTube thumbnails (16:9) from frames of your own clips.
 * Local and free: ffmpeg grabs the frames, cover_render.py (Python + Pillow) draws text, badge and glow.
 *
 *  frames({file, count})  → evenly spaced frames of the clip, saved under data/covers/frames/<id>/
 *  render({picks, ...})   → data/covers/out/<name>.jpg (picks may come from different clips)
 * Images are served at /covers/<path below data/covers>.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const publisher = require("./publish");

const DIR = path.join(__dirname, "data", "covers");
const RENDER = path.join(__dirname, "cover_render.py");
// zscale lives in the pipeline's ffmpeg build, not Homebrew's; it is only needed for HDR (PQ) clips.
const FF_HDR = path.join(os.homedir(), "youtube/.tools/ff");
// Python with Pillow: OpenIQ's own data/venv (see the setup-openiq skill), else the video pipeline's.
const VENV_PYTHON = process.platform === "win32" ? "Scripts/python.exe" : "bin/python";
const PYTHON = [path.join(__dirname, "data/venv", VENV_PYTHON), path.join(os.homedir(), "youtube/.tools/venv", VENV_PYTHON)].find(p => fs.existsSync(p));
const TONEMAP = "zscale=t=linear:npl=203,format=gbrpf32le,zscale=p=bt709,tonemap=mobius:param=0.5:desat=0," +
  "zscale=t=bt709:m=bt709:r=tv,format=yuv420p,eq=contrast=1.08:saturation=1.16:gamma=1.06";
const MAX_FRAMES = 24;
const MAX_TEXT = 40;

const fail = (msg, code = "bad_request") => Object.assign(new Error(msg), { code });
const run = (cmd, args, input) => new Promise((resolve, reject) => {
  const p = execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024 }, (err, out, errOut) =>
    err ? reject(fail(`${path.basename(cmd)} failed: ${(errOut || err.message).slice(-300)}`, "cover_error")) : resolve(out));
  if (input != null) p.stdin.end(input);
});
const url = (abs) => "/covers/" + path.relative(DIR, abs).split(path.sep).join("/");
const clipId = (file) => crypto.createHash("sha1").update(file).digest("hex").slice(0, 12);

async function isHdr(file) {
  const trc = await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=color_transfer", "-of", "csv=p=0", file]);
  return trc.includes("smpte2084");
}

async function grab(file, t, out, hdr) {
  const vf = (hdr ? TONEMAP + "," : "") + "scale=1920:-2";
  await run(hdr ? FF_HDR : "ffmpeg", ["-v", "error", "-y", "-threads", "2", "-ss", t.toFixed(2), "-i", file,
    "-frames:v", "1", "-vf", vf, "-q:v", "2", "-update", "1", out]);
}

/** Evenly spaced frames, skipping the first and last 3% (fades, menus). */
async function frames({ file, count = 12 }) {
  const info = await publisher.probe(file);
  const n = Math.max(2, Math.min(MAX_FRAMES, Math.round(Number(count) || 12)));
  const dir = path.join(DIR, "frames", clipId(info.path));
  fs.mkdirSync(dir, { recursive: true });
  const hdr = await isHdr(info.path);
  const span = info.durationSec * 0.94, start = info.durationSec * 0.03;
  const out = [];
  for (let i = 0; i < n; i++) { // one at a time: 4K HDR decodes are heavy
    const t = start + (span * i) / (n - 1);
    const f = path.join(dir, `${t.toFixed(2)}.jpg`);
    if (!fs.existsSync(f)) await grab(info.path, t, f, hdr);
    out.push({ t: Number(t.toFixed(2)), url: url(f) });
  }
  return { file: info.path, durationSec: info.durationSec, hdr, frames: out };
}

function cleanText(v, name) {
  const s = String(v || "").trim();
  if (s.length > MAX_TEXT) throw fail(`${name} is longer than ${MAX_TEXT} characters`);
  return s;
}

/** Grabs (or reuses) the frame for one pick {file, t, cx}; cx = horizontal focus 0..1. */
async function pickFrame(pick) {
  const info = await publisher.probe(pick.file);
  const t = Number(pick.t);
  if (!(t >= 0 && t <= info.durationSec)) throw fail(`frame time ${pick.t} is outside ${path.basename(info.path)} (0–${info.durationSec.toFixed(1)} s)`);
  const dir = path.join(DIR, "frames", clipId(info.path));
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${t.toFixed(2)}.jpg`);
  if (!fs.existsSync(f)) await grab(info.path, t, f, await isHdr(info.path));
  return { path: f, cx: Math.max(0, Math.min(1, Number(pick.cx ?? 0.5))), name: path.basename(info.path, path.extname(info.path)) };
}

/** picks: 1 or 2 of {file, t, cx}, each may come from a different clip. */
async function render({ picks, orientation = "portrait", headline, subline, badge, corner, blurHud = true }) {
  if (!["portrait", "landscape"].includes(orientation)) throw fail("orientation must be portrait or landscape");
  if (!Array.isArray(picks) || picks.length < 1 || picks.length > 2) throw fail("pick 1 or 2 frames");
  const frameJobs = [];
  for (const p of picks) frameJobs.push(await pickFrame(p));
  const outDir = path.join(DIR, "out");
  fs.mkdirSync(outDir, { recursive: true });
  const base = frameJobs[0].name.replace(/[^\w.-]+/g, "_").slice(0, 60);
  const out = path.join(outDir, `${base}_${orientation === "portrait" ? "9x16" : "16x9"}_${Date.now()}.jpg`);
  const job = {
    out, orientation, layout: frameJobs.length === 2 ? "split" : "single", blurHud: !!blurHud, frames: frameJobs.map(({ path: p, cx }) => ({ path: p, cx })),
    headline: cleanText(headline, "headline"), subline: cleanText(subline, "subline"),
    badge: cleanText(badge, "badge"), corner: cleanText(corner, "corner text"),
  };
  if (!PYTHON) throw fail("Covers need Python with Pillow in data/venv — see .claude/skills/setup-openiq/SKILL.md");
  const res = JSON.parse(await run(PYTHON, [RENDER], JSON.stringify(job)));
  return { path: res.out, url: url(res.out), width: res.width, height: res.height };
}

/** Resolves a /covers/... request to a file inside data/covers, or null. */
function servePath(reqPath) {
  const rel = decodeURIComponent(reqPath.replace(/^\/covers\//, ""));
  const abs = path.resolve(DIR, rel);
  if (!abs.startsWith(DIR + path.sep) || path.extname(abs).toLowerCase() !== ".jpg") return null;
  return fs.existsSync(abs) ? abs : null;
}

module.exports = { frames, render, servePath };
