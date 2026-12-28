"use strict";
/**
 * OpenIQ local store (SQLite via Node's built-in node:sqlite).
 * Owns: response cache, API quota, our own history of public stats
 * (video / channel / keyword snapshots) and the tracked list.
 */
const path = require("path");
const fs = require("fs");
const { DatabaseSync } = require("node:sqlite");

const DATA = path.join(__dirname, "data");
fs.mkdirSync(DATA, { recursive: true });
const db = new DatabaseSync(path.join(DATA, "openiq.db"));

db.exec(`
PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS cache (kind TEXT, key TEXT, t INTEGER, payload TEXT, PRIMARY KEY (kind, key));
CREATE TABLE IF NOT EXISTS quota (date TEXT PRIMARY KEY, units INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS video_snapshots (
  video_id TEXT, ts INTEGER, views INTEGER, likes INTEGER, comments INTEGER,
  channel_id TEXT, title TEXT, published_at TEXT, PRIMARY KEY (video_id, ts));
CREATE TABLE IF NOT EXISTS channel_snapshots (
  channel_id TEXT, ts INTEGER, subs INTEGER, views INTEGER, videos INTEGER, title TEXT,
  PRIMARY KEY (channel_id, ts));
CREATE TABLE IF NOT EXISTS keyword_snapshots (
  term TEXT, ts INTEGER, source TEXT, demand REAL, competition REAL, opportunity REAL,
  est_monthly REAL, med_views REAL, PRIMARY KEY (term, ts, source));
CREATE TABLE IF NOT EXISTS tracked (kind TEXT, ref TEXT, title TEXT, added_at INTEGER, PRIMARY KEY (kind, ref));
CREATE TABLE IF NOT EXISTS sf_posts (
  platform TEXT, post_id TEXT, url TEXT, creator TEXT, creator_id TEXT, caption TEXT,
  posted_at INTEGER, duration REAL, followers INTEGER, source TEXT, query TEXT, first_seen INTEGER,
  PRIMARY KEY (platform, post_id));
CREATE TABLE IF NOT EXISTS sf_snapshots (
  platform TEXT, post_id TEXT, ts INTEGER, views INTEGER, likes INTEGER, comments INTEGER,
  PRIMARY KEY (platform, post_id, ts));
CREATE TABLE IF NOT EXISTS sf_creators (
  platform TEXT, creator_id TEXT, median_views REAL, followers INTEGER, updated_at INTEGER,
  PRIMARY KEY (platform, creator_id));
CREATE TABLE IF NOT EXISTS sf_queries (query TEXT PRIMARY KEY, added_at INTEGER);
CREATE TABLE IF NOT EXISTS bench_shorts (
  video_id TEXT PRIMARY KEY, topic TEXT, title TEXT, channel_id TEXT, username TEXT, country TEXT,
  subscribers INTEGER, published_at TEXT, duration REAL, views INTEGER, likes INTEGER, comments INTEGER,
  imported_at INTEGER);
CREATE TABLE IF NOT EXISTS alerts (
  video_id TEXT PRIMARY KEY, channel_id TEXT, channel_title TEXT, title TEXT, published_at TEXT,
  views INTEGER, multiple REAL, reason TEXT, created_at INTEGER, seen INTEGER DEFAULT 0);
CREATE TABLE IF NOT EXISTS vidiq_knowledge (
  id INTEGER PRIMARY KEY AUTOINCREMENT, tool TEXT NOT NULL, ref TEXT, prompt TEXT, project TEXT,
  credits INTEGER, result TEXT NOT NULL, created_at INTEGER);
CREATE TABLE IF NOT EXISTS ref_reels (
  platform TEXT, post_id TEXT, url TEXT, project TEXT, title TEXT, creator TEXT,
  views INTEGER, breakout REAL, duration REAL, breakdown TEXT NOT NULL, files TEXT, updated_at INTEGER,
  PRIMARY KEY (platform, post_id));
`);

const now = () => Math.floor(Date.now() / 1000);
const TTL = { stats: 6 * 3600, keywords: 24 * 3600, scrape: 12 * 3600, trending: 3600, xpost: 6 * 3600, "radar-search": 6 * 3600, "ig-hashtag": 7 * 86400 };

// ---------- cache ----------
const qCacheGet = db.prepare("SELECT t, payload FROM cache WHERE kind = ? AND key = ?");
const qCacheSet = db.prepare("INSERT OR REPLACE INTO cache (kind, key, t, payload) VALUES (?, ?, ?, ?)");
function cacheGet(kind, key) {
  const row = qCacheGet.get(kind, key);
  if (!row || now() - row.t >= (TTL[kind] || 3600)) return null;
  return JSON.parse(row.payload);
}
function cacheSet(kind, key, payload) {
  qCacheSet.run(kind, key, now(), JSON.stringify(payload));
}

// ---------- quota (YouTube Data API units, per UTC day) ----------
const today = () => new Date().toISOString().slice(0, 10);
const qQuotaGet = db.prepare("SELECT units FROM quota WHERE date = ?");
const qQuotaAdd = db.prepare("INSERT INTO quota (date, units) VALUES (?, ?) ON CONFLICT(date) DO UPDATE SET units = units + excluded.units");
function quota() {
  const row = qQuotaGet.get(today());
  return { date: today(), units: row ? row.units : 0 };
}
function spend(n) {
  qQuotaAdd.run(today(), n);
  return quota().units;
}

// ---------- snapshots ----------
const MIN_GAP = 30 * 60; // don't store two snapshots of the same thing within 30 min
const qLastVideo = db.prepare("SELECT MAX(ts) AS ts FROM video_snapshots WHERE video_id = ?");
const qInsVideo = db.prepare("INSERT OR IGNORE INTO video_snapshots VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
function recordVideos(videos) {
  const t = now();
  for (const v of videos) {
    const last = qLastVideo.get(v.videoId).ts;
    if (last && t - last < MIN_GAP) continue;
    qInsVideo.run(v.videoId, t, v.views ?? 0, v.likes ?? 0, v.comments ?? 0, v.channelId ?? null, v.title ?? null, v.publishedAt ?? null);
  }
}
const qLastChannel = db.prepare("SELECT MAX(ts) AS ts FROM channel_snapshots WHERE channel_id = ?");
const qInsChannel = db.prepare("INSERT OR IGNORE INTO channel_snapshots VALUES (?, ?, ?, ?, ?, ?)");
function recordChannel(c) {
  const t = now();
  const last = qLastChannel.get(c.id).ts;
  if (last && t - last < MIN_GAP) return;
  qInsChannel.run(c.id, t, c.subs ?? null, c.totalViews ?? null, c.videoCount ?? null, c.title ?? null);
}
const qInsKeyword = db.prepare("INSERT OR IGNORE INTO keyword_snapshots VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
function recordKeyword(source, k) {
  qInsKeyword.run(k.term, now(), source, k.demand ?? null, k.competition ?? null, k.opportunity ?? null, k.estMonthly ?? null, k.medViews ?? null);
}

// One row per keyword, source and day, so a cached vidIQ result is kept without piling up duplicates.
const qInsKeywordDaily = db.prepare(`INSERT INTO keyword_snapshots SELECT ?,?,?,?,?,?,?,?
  WHERE NOT EXISTS (SELECT 1 FROM keyword_snapshots WHERE term = ? AND source = ? AND ts > ?)`);
function recordKeywordDaily(source, k) {
  qInsKeywordDaily.run(k.term, now(), source, k.demand ?? null, k.competition ?? null, k.opportunity ?? null,
    k.estMonthly ?? null, k.medViews ?? null, k.term, source, now() - 86400);
}

// Snapshot 12–168 h old to measure recent VPH (vidIQ's method ②, recovered from the extension).
const qVphBase = db.prepare(`SELECT ts, views FROM video_snapshots
  WHERE video_id = ? AND ts BETWEEN ? AND ? ORDER BY ts DESC LIMIT 1`);
function historicalVph(videoId, currentViews) {
  const t = now();
  const row = qVphBase.get(videoId, t - 168 * 3600, t - 12 * 3600);
  if (!row) return null;
  const vph = (currentViews - row.views) / ((t - row.ts) / 3600);
  return Number.isFinite(vph) && vph >= 0 && vph <= currentViews ? vph : null;
}

const qVideoHistory = db.prepare("SELECT ts, views, likes, comments FROM video_snapshots WHERE video_id = ? ORDER BY ts");
const qChannelHistory = db.prepare("SELECT ts, subs, views, videos FROM channel_snapshots WHERE channel_id = ? ORDER BY ts");
const qKeywordHistory = db.prepare("SELECT ts, source, demand, competition, opportunity, est_monthly, med_views FROM keyword_snapshots WHERE term = ? ORDER BY ts");
const history = {
  video: (id) => qVideoHistory.all(id),
  channel: (id) => qChannelHistory.all(id),
  keyword: (term) => qKeywordHistory.all(term),
};

// ---------- tracked list ----------
const KINDS = new Set(["channel", "keyword"]);
const qTrackAdd = db.prepare("INSERT OR IGNORE INTO tracked VALUES (?, ?, ?, ?)");
const qTrackDel = db.prepare("DELETE FROM tracked WHERE kind = ? AND ref = ?");
const qTrackAll = db.prepare("SELECT kind, ref, title, added_at FROM tracked ORDER BY kind, added_at");
function track(kind, ref, title) {
  if (!KINDS.has(kind) || !ref) throw Object.assign(new Error("kind must be channel|keyword and ref required"), { code: "bad_request" });
  qTrackAdd.run(kind, ref, title ?? null, now());
}
const untrack = (kind, ref) => qTrackDel.run(kind, ref);
const tracked = () => qTrackAll.all();

// ---------- short-form radar (YouTube Shorts, Instagram Reels, TikTok) ----------
const qSfUpsert = db.prepare(`INSERT INTO sf_posts VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(platform, post_id) DO UPDATE SET caption = excluded.caption,
  followers = COALESCE(excluded.followers, sf_posts.followers), duration = COALESCE(excluded.duration, sf_posts.duration)`);
const qSfSnap = db.prepare("INSERT OR IGNORE INTO sf_snapshots VALUES (?,?,?,?,?,?)");
const qSfCreatorSet = db.prepare("INSERT OR REPLACE INTO sf_creators VALUES (?,?,?,?,?)");
const qSfCreatorGet = db.prepare("SELECT median_views, followers, updated_at FROM sf_creators WHERE platform = ? AND creator_id = ?");
/** post: {platform, postId, url, creator, creatorId, caption, postedAt (unix s), duration, followers, source, query, views, likes, comments} */
function recordShortform(post) {
  qSfUpsert.run(post.platform, post.postId, post.url ?? null, post.creator ?? null, post.creatorId ?? null,
    post.caption ?? null, post.postedAt ?? null, post.duration ?? null, post.followers ?? null,
    post.source, post.query ?? null, now());
  qSfSnap.run(post.platform, post.postId, now(), post.views ?? null, post.likes ?? null, post.comments ?? null);
}
const setCreator = (platform, id, medianViews, followers) => qSfCreatorSet.run(platform, id, medianViews ?? null, followers ?? null, now());
const getCreator = (platform, id) => qSfCreatorGet.get(platform, id) || null;
/** Latest snapshot per post, joined with its creator's median. Newest-first by default. */
const qSfLatest = db.prepare(`
  SELECT p.*, s.likes, s.comments, s.ts AS snap_ts, c.median_views AS creator_median,
    COALESCE(s.views, (SELECT views FROM sf_snapshots WHERE platform = p.platform AND post_id = p.post_id
      AND views IS NOT NULL ORDER BY ts DESC LIMIT 1)) AS views
  FROM sf_posts p
  JOIN sf_snapshots s ON s.platform = p.platform AND s.post_id = p.post_id
   AND s.ts = (SELECT MAX(ts) FROM sf_snapshots WHERE platform = p.platform AND post_id = p.post_id)
  LEFT JOIN sf_creators c ON c.platform = p.platform AND c.creator_id = p.creator_id
  WHERE (?1 IS NULL OR p.platform = ?1) AND (p.posted_at IS NULL OR p.posted_at >= ?2)`);
const shortformPosts = (platform, sinceDays) => qSfLatest.all(platform ?? null, now() - sinceDays * 86400);
const shortformIds = (platform) => db.prepare("SELECT post_id, url FROM sf_posts WHERE platform = ?").all(platform);
const qQueries = db.prepare("SELECT query FROM sf_queries ORDER BY added_at");
const sfQueries = () => qQueries.all().map(r => r.query);
const addSfQuery = (q) => db.prepare("INSERT OR IGNORE INTO sf_queries VALUES (?, ?)").run(q, now());
const removeSfQuery = (q) => db.prepare("DELETE FROM sf_queries WHERE query = ?").run(q);

// ---------- Shorts benchmarks (an imported research dataset, kept apart from the radar's niche posts) ----------
const qBenchIns = db.prepare("INSERT OR IGNORE INTO bench_shorts VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)");
const qBenchCount = db.prepare("SELECT COUNT(*) AS n FROM bench_shorts");
/** rows: [{videoId, topic, title, channelId, username, country, subscribers, publishedAt, duration, views, likes, comments}].
 *  Written a page at a time, so a large dataset never sits in one long transaction. Re-importing is harmless. */
function importBenchmarks(rows, pageSize = 5000) {
  for (let i = 0; i < rows.length; i += pageSize) {
    db.exec("BEGIN");
    try {
      for (const r of rows.slice(i, i + pageSize)) qBenchIns.run(r.videoId, r.topic ?? null, r.title ?? null, r.channelId ?? null,
        r.username ?? null, r.country ?? null, r.subscribers ?? null, r.publishedAt ?? null, r.duration ?? null,
        r.views ?? null, r.likes ?? null, r.comments ?? null, now());
      db.exec("COMMIT");
    } catch (e) { db.exec("ROLLBACK"); throw e; }
  }
  return { received: rows.length, stored: qBenchCount.get().n };
}

const TIERS = [["under 10k", 0, 1e4], ["10k–100k", 1e4, 1e5], ["100k–1M", 1e5, 1e6], ["1M+", 1e6, Infinity]];
const LENGTHS = [["under 15 s", 0, 15], ["15–30 s", 15, 30], ["30–45 s", 30, 45], ["45–60 s", 45, 60], ["over 60 s", 60, Infinity]];
const medianOf = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); const m = Math.floor(s.length / 2);
  return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };
const qBenchRows = db.prepare("SELECT subscribers, duration, views, likes, comments FROM bench_shorts WHERE (? IS NULL OR topic = ?)");
const qBenchTopics = db.prepare("SELECT topic, COUNT(*) AS n FROM bench_shorts GROUP BY topic ORDER BY n DESC");
/** Typical views, views per subscriber and (likes+comments)/views for one topic (null = all), split by channel size and by length. */
function benchStats({ topic = null } = {}) {
  const rows = qBenchRows.all(topic, topic).filter(r => r.views > 0);
  const sum = (list) => ({
    posts: list.length, medianViews: medianOf(list.map(r => r.views)),
    viewsPerSub: medianOf(list.filter(r => r.subscribers > 0).map(r => r.views / r.subscribers)),
    engagement: medianOf(list.filter(r => r.likes != null && r.comments != null).map(r => (r.likes + r.comments) / r.views)),
  });
  return {
    topic, total: qBenchCount.get().n, topics: qBenchTopics.all(),
    byChannelSize: TIERS.map(([name, lo, hi]) => ({ tier: name, ...sum(rows.filter(r => r.subscribers >= lo && r.subscribers < hi)) })),
    byLength: LENGTHS.map(([name, lo, hi]) => ({ bucket: name, ...sum(rows.filter(r => r.duration >= lo && r.duration < hi)) })),
  };
}

// ---------- competitor alerts ----------
/** Latest snapshot of each of a channel's videos, newest upload first. */
const qVideoTitles = db.prepare("SELECT channel_id AS channelId, title, MAX(views) AS views FROM video_snapshots WHERE title IS NOT NULL AND channel_id IS NOT NULL GROUP BY video_id");
/** Every saved video once: {channelId, title, views}. */
const videoTitles = () => qVideoTitles.all();
const qChannelVideos = db.prepare(`SELECT v.video_id, v.title, v.published_at, v.views, v.likes, v.comments FROM video_snapshots v
  WHERE v.channel_id = ? AND v.ts = (SELECT MAX(ts) FROM video_snapshots WHERE video_id = v.video_id)
  ORDER BY v.published_at DESC LIMIT ?`);
const channelVideos = (channelId, limit = 50) => qChannelVideos.all(channelId, limit);
const knownVideo = (id) => !!qLastVideo.get(id).ts;
const qChannelTitle = db.prepare("SELECT title FROM channel_snapshots WHERE channel_id = ? ORDER BY ts DESC LIMIT 1");
const channelTitle = (id) => (qChannelTitle.get(id) || {}).title || null;
const qAlertUpsert = db.prepare(`INSERT INTO alerts VALUES (?,?,?,?,?,?,?,?,?,0)
  ON CONFLICT(video_id) DO UPDATE SET views = excluded.views, multiple = excluded.multiple, reason = excluded.reason, title = excluded.title`);
/** a: {videoId, channelId, channelTitle, title, publishedAt, views, multiple, reason} */
const upsertAlert = (a) => qAlertUpsert.run(a.videoId, a.channelId, a.channelTitle ?? null, a.title ?? null, a.publishedAt ?? null,
  a.views ?? 0, a.multiple ?? null, a.reason, now());
const alerts = (sinceDays = 14) => db.prepare("SELECT * FROM alerts WHERE created_at >= ? ORDER BY seen, created_at DESC").all(now() - sinceDays * 86400);
const markAlertsSeen = () => db.prepare("UPDATE alerts SET seen = 1 WHERE seen = 0").run();

/** Latest OpenIQ keyword score per term from the last `days` days (for daily ideas). */
const keywordScores = (days = 30) => db.prepare(`SELECT k.term, k.demand, k.competition, k.opportunity FROM keyword_snapshots k
  WHERE k.source = 'openiq' AND k.ts >= ? AND k.ts = (SELECT MAX(ts) FROM keyword_snapshots WHERE term = k.term AND source = 'openiq')`).all(now() - days * 86400);

// ---------- vidIQ knowledge: every paid vidIQ result, kept so it is never bought twice ----------
/** k: {tool, result, ref?, prompt?, project?, credits?}; result may be text or any JSON value. */
function saveVidiq(k) {
  if (!k || !k.tool || k.result == null) throw Object.assign(new Error("tool and result required"), { code: "bad_request" });
  const result = typeof k.result === "string" ? k.result : JSON.stringify(k.result);
  const r = db.prepare("INSERT INTO vidiq_knowledge (tool, ref, prompt, project, credits, result, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(String(k.tool), k.ref ?? null, k.prompt ?? null, k.project ?? null, Number.isFinite(k.credits) ? k.credits : null, result, now());
  return Number(r.lastInsertRowid);
}
const vidiqKnowledge = ({ tool = null, project = null, limit = 50 } = {}) => db.prepare(
  `SELECT * FROM vidiq_knowledge WHERE (?1 IS NULL OR tool = ?1) AND (?2 IS NULL OR project = ?2) ORDER BY id DESC LIMIT ?3`)
  .all(tool, project, Math.min(Math.max(Number(limit) || 50, 1), 500));

// ---------- reference reels (analysed competitor reels, vidIQ breakdown fields + beats + local files) ----------
const REF_PLATFORMS = new Set(["youtube", "instagram", "tiktok"]);
/** Upsert one analysed reel. breakdown: {concept, hook:{visual,text,audio}, format:{style,template,is_looped},
 *  execution:{pacing,text_overlays,visual_changes}, audio:{mix,sfx}, beats:[{t,what}], verdict, ...}. */
function saveRef(r) {
  if (!r || !REF_PLATFORMS.has(r.platform) || !r.postId || !r.breakdown || typeof r.breakdown !== "object")
    throw Object.assign(new Error("platform (youtube|instagram|tiktok), postId and breakdown{} required"), { code: "bad_request" });
  const num = (x) => (Number.isFinite(Number(x)) && x !== null && x !== "" ? Number(x) : null);
  db.prepare(`INSERT OR REPLACE INTO ref_reels (platform, post_id, url, project, title, creator, views, breakout, duration,
    breakdown, files, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(r.platform, String(r.postId), r.url ?? null, r.project ?? null, r.title ?? null, r.creator ?? null,
      num(r.views), num(r.breakout), num(r.duration), JSON.stringify(r.breakdown), r.files ? JSON.stringify(r.files) : null, now());
  return { platform: r.platform, postId: String(r.postId) };
}
/** Reference reels by project and/or text (title, creator, breakdown), most viewed first. */
const refs = ({ project = null, q = null, limit = 50 } = {}) => db.prepare(
  `SELECT * FROM ref_reels WHERE (?1 IS NULL OR project = ?1)
     AND (?2 IS NULL OR title LIKE ?2 OR creator LIKE ?2 OR breakdown LIKE ?2)
   ORDER BY views DESC NULLS LAST LIMIT ?3`)
  .all(project, q ? `%${q}%` : null, Math.min(Math.max(Number(limit) || 50, 1), 200))
  .map(row => ({ ...row, breakdown: JSON.parse(row.breakdown), files: row.files ? JSON.parse(row.files) : null }));

function stats() {
  const count = (t) => db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n;
  return {
    videoSnapshots: count("video_snapshots"), channelSnapshots: count("channel_snapshots"),
    keywordSnapshots: count("keyword_snapshots"), cached: count("cache"), tracked: count("tracked"),
    shortformPosts: count("sf_posts"), shortformSnapshots: count("sf_snapshots"), vidiqKnowledge: count("vidiq_knowledge"),
    refReels: count("ref_reels"),
  };
}

module.exports = {
  cacheGet, cacheSet, quota, spend,
  recordVideos, recordChannel, recordKeyword, recordKeywordDaily, historicalVph, history,
  track, untrack, tracked, stats,
  recordShortform, setCreator, getCreator, shortformPosts, shortformIds, sfQueries, addSfQuery, removeSfQuery,
  importBenchmarks, benchStats,
  channelVideos, videoTitles, knownVideo, channelTitle, upsertAlert, alerts, markAlertsSeen, keywordScores,
  saveVidiq, vidiqKnowledge, saveRef, refs,
};
