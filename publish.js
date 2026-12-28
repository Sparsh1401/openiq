"use strict";
/**
 * Publisher: post a local video to Instagram (as a Reel) and/or YouTube.
 *
 * Tokens come from oauth.js (Connect buttons in Settings).
 *
 * Instagram (Graph API):
 *  - Always vidIQ's route: the file is hosted on vidIQ (vidiq_video_upload, 0 credits) and Meta
 *    fetches it by video_url. Meta's direct rupload is intermittent and rejects reels > 60 s
 *    (ProcessingFailedError, tested 2026-12-12 and 2026-12-16), so it is not used.
 *  Staging and publishing are separate calls: nothing goes live until publishInstagram().
 *
 * YouTube (Data API): resumable upload, private by default.
 */
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");
const oauth = require("./oauth");

const GRAPH = "https://graph.facebook.com/v22.0";
const VIDEO_EXT = new Set([".mp4", ".mov"]);

const fail = (msg, code = "bad_request") => Object.assign(new Error(msg), { code });
const run = (cmd, args, opts = {}) => new Promise((resolve, reject) =>
  execFile(cmd, args, { maxBuffer: 16 * 1024 * 1024, ...opts }, (err, out, errOut) =>
    err ? reject(fail(`${path.basename(cmd)} failed: ${(errOut || err.message).slice(-300)}`, "publish_error")) : resolve(out)));

function checkFile(file) {
  const p = path.resolve(String(file || ""));
  if (!VIDEO_EXT.has(path.extname(p).toLowerCase())) throw fail("file must be .mp4 or .mov");
  if (!fs.existsSync(p) || !fs.statSync(p).isFile()) throw fail("file not found: " + p);
  return p;
}

async function probe(file) {
  const p = checkFile(file);
  const out = JSON.parse(await run("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", p]));
  const v = out.streams.find(s => s.codec_type === "video") || {};
  const durationSec = Number(out.format.duration);
  return {
    path: p, durationSec, sizeBytes: Number(out.format.size), width: v.width, height: v.height,
    codec: v.codec_name, pixFmt: v.pix_fmt,
    instagramRoute: "hosted (vidIQ link)",
  };
}

// ---------- Instagram ----------
const igAccount = () => oauth.instagramAccount();
async function graph(method, endpoint, params) {
  const a = igAccount();
  const body = new URLSearchParams({ ...params, access_token: a.access_token });
  const url = method === "GET" ? `${GRAPH}/${endpoint}?${body}` : `${GRAPH}/${endpoint}`;
  const r = await fetch(url, method === "GET" ? {} : { method, body });
  const j = await r.json();
  if (j.error) throw fail("Instagram: " + (j.error.error_user_msg || j.error.message), "publish_error");
  return j;
}

async function hostOnVidiq(file, sizeBytes, vidiqTool) {
  const start = await vidiqTool("vidiq_video_upload", {
    localFile: { path: file, sizeBytes, contentType: file.toLowerCase().endsWith(".mov") ? "video/quicktime" : "video/mp4" },
    title: path.basename(file),
  });
  if (start.command) await run("/bin/sh", ["-c", start.command], { timeout: 30 * 60 * 1000 });
  for (let i = 0; i < 60; i++) {
    const s = await vidiqTool("vidiq_video_upload", { uploadId: start.uploadId });
    if (s.status === "ready" && s.videoUrl) return s.videoUrl;
    if (s.status === "failed") throw fail("vidIQ hosting failed", "publish_error");
    await new Promise(r => setTimeout(r, 5000));
  }
  throw fail("vidIQ hosting did not finish in 5 min", "publish_error");
}

const TRIAL = new Set(["MANUAL", "SS_PERFORMANCE"]);
/** Container fields for a reel. trial: MANUAL | SS_PERFORMANCE posts it as a trial reel (non-followers first). */
function reelParams({ caption, thumbOffsetMs, trial }) {
  const t = trial == null || trial === "" ? null : String(trial).toUpperCase();
  if (t && !TRIAL.has(t)) throw fail("trial must be MANUAL or SS_PERFORMANCE");
  return { media_type: "REELS", ...(caption ? { caption } : {}),
    ...(thumbOffsetMs != null ? { thumb_offset: String(Math.max(0, Math.round(Number(thumbOffsetMs)))) } : {}),
    ...(t ? { trial_params: JSON.stringify({ graduation_strategy: t }) } : {}) };
}

/** Uploads and stages the reel. Returns { containerId, route }. Nothing is posted yet. */
async function stageInstagram({ file, caption, thumbOffsetMs, trial }, vidiqTool) {
  const base = reelParams({ caption, thumbOffsetMs, trial });
  const info = await probe(file);
  const a = igAccount();
  // Same route vidIQ uses: host the file, Meta fetches it by video_url (no 60 s limit, no flaky rupload).
  const videoUrl = await hostOnVidiq(info.path, info.sizeBytes, vidiqTool);
  const c = await graph("POST", `${a.user_id}/media`, { ...base, video_url: videoUrl });
  return { containerId: c.id, route: "hosted" };
}

const instagramStatus = (containerId) => graph("GET", String(containerId), { fields: "status_code,status" });

/** Publishes a FINISHED container. This makes the reel public. */
async function publishInstagram(containerId) {
  const s = await instagramStatus(containerId);
  if (s.status_code !== "FINISHED") throw fail(`container is ${s.status_code}, not FINISHED yet`);
  const a = igAccount();
  const m = await graph("POST", `${a.user_id}/media_publish`, { creation_id: String(containerId) });
  const info = await graph("GET", m.id, { fields: "permalink" }).catch(() => ({}));
  return { mediaId: m.id, permalink: info.permalink || null };
}

// ---------- YouTube ----------
/** Uploads to YouTube. privacy: private (default) | unlisted | public; publishAt (ISO) schedules a private video. */
async function uploadYouTube({ file, title, description = "", tags = [], categoryId = "22", privacy = "private", publishAt = null }) {
  const info = await probe(file);
  if (!title || String(title).length > 100) throw fail("YouTube title is required, max 100 characters");
  const tagList = (Array.isArray(tags) ? tags : String(tags).split(",")).map(s => s.trim()).filter(Boolean);
  if (tagList.reduce((n, t) => n + t.length + (t.includes(" ") ? 2 : 0) + 1, 0) > 500) throw fail("YouTube tags exceed 500 characters");
  const token = await oauth.youtubeToken();
  if (!token) throw fail("YouTube is not connected — click Connect YouTube in Settings", "publish_error");
  const meta = {
    snippet: { title, description, tags: tagList, categoryId },
    status: { privacyStatus: publishAt ? "private" : privacy, ...(publishAt ? { publishAt } : {}), selfDeclaredMadeForKids: false },
  };
  const init = await fetch("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST", body: JSON.stringify(meta),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "X-Upload-Content-Length": String(info.sizeBytes), "X-Upload-Content-Type": "video/*" },
  });
  const loc = init.headers.get("location");
  if (!loc) throw fail("YouTube refused the upload: " + (await init.text()).slice(0, 200), "publish_error");
  const up = await fetch(loc, { method: "PUT", duplex: "half", body: fs.createReadStream(info.path),
    headers: { Authorization: `Bearer ${token}`, "Content-Length": String(info.sizeBytes), "Content-Type": "video/*" } });
  const v = await up.json();
  if (!v.id) throw fail("YouTube upload failed: " + JSON.stringify(v.error || v).slice(0, 200), "publish_error");
  return { videoId: v.id, url: `https://youtu.be/${v.id}`, privacy: v.status && v.status.privacyStatus, publishAt: v.status && v.status.publishAt };
}

const YT_PRIVACY = new Set(["private", "unlisted", "public"]);

/** Changes an uploaded video's visibility (e.g. private -> public). Other status fields are kept; a schedule is dropped. */
async function setYouTubePrivacy({ videoId, privacy = "public" }) {
  const id = String(videoId || "").trim();
  if (!/^[\w-]{11}$/.test(id)) throw fail("videoId must be an 11-character YouTube id");
  if (!YT_PRIVACY.has(privacy)) throw fail("privacy must be private, unlisted or public");
  const token = await oauth.youtubeToken();
  if (!token) throw fail("YouTube is not connected — click Connect YouTube in Settings", "publish_error");
  const auth = { Authorization: `Bearer ${token}` };
  const got = await (await fetch(`https://www.googleapis.com/youtube/v3/videos?part=status&id=${id}`, { headers: auth })).json();
  const current = got.items && got.items[0] && got.items[0].status;
  if (!current) throw fail("video not found on your channel: " + id, "publish_error");
  const { publishAt, ...kept } = current;
  const r = await fetch("https://www.googleapis.com/youtube/v3/videos?part=status", {
    method: "PUT", headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ id, status: { ...kept, privacyStatus: privacy } }),
  });
  const v = await r.json();
  if (!r.ok) throw fail("YouTube refused the change: " + JSON.stringify(v.error || v).slice(0, 200), "publish_error");
  return { videoId: id, url: `https://youtu.be/${id}`, privacy: v.status.privacyStatus };
}

module.exports = { probe, reelParams, stageInstagram, instagramStatus, publishInstagram, uploadYouTube, setYouTubePrivacy };
