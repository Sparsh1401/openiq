"use strict";
/**
 * Short-form radar: collects public stats for Shorts / Reels / TikToks on any topic,
 * keeps snapshots in SQLite and ranks posts by a transparent "working score".
 *
 * Sources (what each platform allows from this Mac):
 *  - YouTube Shorts: official Data API (views, likes, comments, creator median) — automatic.
 *  - Instagram Reels: yt-dlp per reel without login gives likes + comments (no views) — automatic refresh.
 *  - TikTok: unreachable from this network (blocked in India); posts arrive via vidIQ imports only.
 */
const { execFile } = require("child_process");
const { categorizeFormat } = require("./formats");
const { suggestTopics } = require("./topics");

const OTHER = "Other";
const AUTO_TOPICS = 8;

const escapeRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** First topic with a keyword in the text (whole words, plural allowed), else "Other". */
function matchTopic(text, topics) {
  const t = String(text || "");
  const hit = topics.find(tp => tp.keywords.some(k => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRe(k)}s?(?=$|[^\\p{L}\\p{N}])`, "iu").test(t)));
  return hit ? hit.name : OTHER;
}

const STOP = new Set(("a an and are as at be but by can do does for from get got has have how i if in into is it its " +
  "just me my of on or our should so than that the their them then there these they this to up us was we what when where " +
  "which who why will with you your dont").split(" "));
const FILLER = new Set(["shorts", "short", "viral", "fyp", "foryou", "trending", "gaming", "gameplay", "video", "reel", "reels", "subscribe"]);
/**
 * Search terms for "more like this video". vidIQ's seedVideoId search matches the seed's title wording, so
 * "Who to Let In for the Most Money" returns money videos. Here the seed's own tags weigh in as well:
 * every mention in the title or a tag counts 1, so words the creator repeated in their tags rank first;
 * hashtags, stop words and filler are dropped.
 * The `max` best terms come back in title order.
 */
function seedQuery({ title = "", tags = [] } = {}, max = 6) {
  const words = (s) => String(s).toLowerCase().replace(/#\S+/g, " ").match(/[\p{L}\p{N}'’]+/gu) || [];
  const score = new Map();
  const add = (raw, n) => {
    const w = raw.replace(/['’]s$/, "").replace(/['’]/g, "");
    if (w && !STOP.has(w) && !FILLER.has(w)) score.set(w, (score.get(w) || 0) + n);
  };
  words(title).forEach(w => add(w, 1));
  (tags || []).forEach(t => words(t).forEach(w => add(w, 1)));
  const order = [...score.keys()]; // first seen = title order, then tag order
  const keep = new Set([...score.entries()].sort((a, b) => b[1] - a[1] || order.indexOf(a[0]) - order.indexOf(b[0]))
    .slice(0, max).map(([w]) => w));
  return order.filter(w => keep.has(w)).join(" ");
}

// ---------- hashtags (YouTube's public /hashtag/<tag> page, 0 quota units) ----------
const MULT = { K: 1e3, M: 1e6, B: 1e9 };
/** "13M videos", "1.9M channels", "1,234 videos" → number, else null. */
function parseCount(s) {
  const m = String(s).replace(/,/g, "").match(/(\d+(?:\.\d+)?)\s*([KMB])?/i);
  return m ? Math.round(Number(m[1]) * (MULT[(m[2] || "").toUpperCase()] || 1)) : null;
}
/** "#GTA6" → "gta6"; null for anything YouTube would not treat as one hashtag. */
function normalizeTag(t) {
  const s = String(t || "").trim().replace(/^#+/, "").toLowerCase();
  return /^[\p{L}\p{N}_]{1,100}$/u.test(s) ? s : null;
}
/** Hashtag Shorts page → {videos, channels, ids}: the size line YouTube shows and the Shorts in page order. */
function parseHashtagPage(html) {
  const line = (html.match(/"metadataParts":\[\{"text":\{"content":"([^"]*videos[^"]*)"/) || [])[1] || "";
  const [v, c] = line.split(/\s*(?:•|\\u2022)\s*/);
  const ids = [...new Set([...html.matchAll(/"entityId":"shorts-shelf-item-([\w-]{11})"/g)].map(m => m[1]))];
  return { videos: v ? parseCount(v) : null, channels: c ? parseCount(c) : null, ids };
}
const BROWSER_UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
async function fetchHashtagPage(tag) {
  const res = await fetch(`https://www.youtube.com/hashtag/${encodeURIComponent(tag)}/shorts?hl=en`,
    { headers: { "User-Agent": BROWSER_UA, "Accept-Language": "en" }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw Object.assign(new Error(`hashtag page ${res.status}`), { code: "upstream" });
  return parseHashtagPage(await res.text());
}

// ---------- Instagram hashtags: answers of instagram.com's own web API, read by the OpenIQ extension ----------
// (vidIQ's extension does the same: same-origin fetch with the user's Instagram login, no Graph API review.)
const toNum = (x) => (x == null || x === "" || !Number.isFinite(Number(x)) ? null : Number(x));
/** /api/v1/tags/search/?q= → [{tag, mediaCount}] (vidIQ reads `results` or `tags`). */
function parseIgTagSearch(json) {
  const list = json && (Array.isArray(json.results) ? json.results : Array.isArray(json.tags) ? json.tags : []);
  return (list || []).map(t => ({ tag: normalizeTag(t && t.name), mediaCount: toNum(t && t.media_count) })).filter(t => t.tag);
}
/** /api/v1/tags/web_info/?tag_name= → {mediaCount, posts}: every media object in its sections, first sighting wins. */
function parseIgTagInfo(json) {
  const data = (json && json.data) || {};
  const seen = new Map();
  (function walk(o) {
    if (!o || typeof o !== "object") return;
    if (Array.isArray(o)) return o.forEach(walk);
    if (typeof o.code === "string" && o.taken_at && !seen.has(o.code)) {
      const user = (o.user && o.user.username) || null;
      seen.set(o.code, { platform: "instagram", postId: o.code, url: `https://www.instagram.com/reel/${o.code}/`, creator: user, creatorId: user,
        caption: ((o.caption && o.caption.text) || "").slice(0, 300), postedAt: toNum(o.taken_at), duration: toNum(o.video_duration),
        views: toNum(o.play_count) ?? toNum(o.ig_play_count) ?? toNum(o.view_count), likes: toNum(o.like_count), comments: toNum(o.comment_count) });
    }
    Object.values(o).forEach(walk);
  })(data);
  return { mediaCount: toNum(data.media_count), posts: [...seen.values()] };
}

const DAY = 86400;
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const nowS = () => Math.floor(Date.now() / 1000);

/**
 * Working score 0–100 = breakout (50) + views/hour (30) + engagement (20).
 * Parts that a platform does not expose are left out and the rest re-weighted,
 * so an Instagram reel without view counts is scored on breakout by likes only.
 */
function workingScore({ breakout, vph, engagement }) {
  const parts = [];
  if (breakout != null) parts.push([50, clamp01(Math.log10(Math.max(breakout, 1)) / 3)]); // 1000× = full
  if (vph != null) parts.push([30, clamp01(Math.log10(1 + vph) / 4)]); // 10k VPH = full
  if (engagement != null) parts.push([20, clamp01(engagement / 0.1)]); // 10% = full
  const w = parts.reduce((s, [wt]) => s + wt, 0);
  return w ? Math.round(parts.reduce((s, [wt, v]) => s + wt * v, 0) * 100 / w) : null;
}

function createRadar({ yt, store, median, iso8601ToSec }) {
  // ---------- YouTube Shorts ----------
  async function creatorMedianYT(channelId) {
    const c = store.getCreator("youtube", channelId);
    if (c && nowS() - c.updated_at < DAY) return c.median_views;
    const ch = await yt("channels", { part: "contentDetails,statistics", id: channelId }, "channels");
    const item = ch.items && ch.items[0];
    if (!item) return null;
    const pl = await yt("playlistItems", { part: "contentDetails", playlistId: item.contentDetails.relatedPlaylists.uploads, maxResults: 30 }, "playlistItems");
    const ids = pl.items.map(i => i.contentDetails.videoId);
    if (!ids.length) return null;
    const v = await yt("videos", { part: "statistics", id: ids.join(",") }, "videos");
    const med = median(v.items.map(i => Number(i.statistics.viewCount) || 0));
    store.setCreator("youtube", channelId, med, Number(item.statistics.subscriberCount) || null);
    return med;
  }

  // One query ≈ 100 (search) + 1 (videos) + ≤3 per new creator (median, cached 24 h).
  async function crawlYouTube(query, opts) { return (await fetchYouTube(query, opts)).length; }
  /** Fetch the last 30 days' most-viewed Shorts for any query, store them, return their ids. */
  async function fetchYouTube(query, { maxNewCreators = 10 } = {}) {
    const after = new Date(Date.now() - 30 * DAY * 1000).toISOString();
    const s = await yt("search", { part: "snippet", q: query, type: "video", videoDuration: "short", order: "viewCount", publishedAfter: after, maxResults: 25 }, "search");
    return storeYouTube(s.items.map(i => i.id.videoId).filter(Boolean), query, { maxNewCreators });
  }
  /** Read stats for up to 50 video ids (1 unit + ≤3 per new creator), keep the Shorts, return their ids. */
  async function storeYouTube(ids, query, { maxNewCreators = 10 } = {}) {
    if (!ids.length) return [];
    const v = await yt("videos", { part: "snippet,statistics,contentDetails", id: ids.slice(0, 50).join(",") }, "videos");
    let fetched = 0;
    const stored = [];
    for (const it of v.items) {
      const dur = iso8601ToSec(it.contentDetails.duration);
      if (dur == null || dur > 180) continue; // Shorts are ≤ 3 min
      const cid = it.snippet.channelId;
      if (!store.getCreator("youtube", cid) && fetched < maxNewCreators) {
        fetched++;
        await creatorMedianYT(cid).catch(() => null);
      }
      store.recordShortform({
        platform: "youtube", postId: it.id, url: `https://www.youtube.com/shorts/${it.id}`,
        creator: it.snippet.channelTitle, creatorId: cid, caption: it.snippet.title,
        postedAt: Math.floor(new Date(it.snippet.publishedAt).getTime() / 1000), duration: dur,
        source: "youtube-api", query,
        views: Number(it.statistics.viewCount) || 0, likes: Number(it.statistics.likeCount) || 0,
        comments: Number(it.statistics.commentCount) || 0,
      });
      stored.push(it.id);
    }
    return stored;
  }

  /** "More like this video" (vidIQ outliers seedVideoId): terms from the seed's title + tags, ≈1 + one search. */
  async function fetchLike(videoId) {
    const v = await yt("videos", { part: "snippet", id: videoId }, "videos");
    const it = v.items && v.items[0];
    if (!it) throw Object.assign(new Error("seed video not found"), { code: "bad_request" });
    const q = seedQuery(it.snippet);
    return { q, seedChannel: it.snippet.channelId, ids: await fetchYouTube(q) };
  }

  /** Size of a hashtag on YouTube, cached 12 h with the other scrapes. */
  async function hashtagSize(tag) {
    const hit = store.cacheGet("scrape", "hashtag:" + tag);
    if (hit) return hit;
    const { videos, channels, ids } = await fetchHashtagPage(tag);
    const out = { tag, videos, channels, ids };
    store.cacheSet("scrape", "hashtag:" + tag, out);
    return out;
  }
  /** Hashtag search: its size, and its Shorts stored for ranking (≈1 unit, no search call). */
  async function fetchHashtag(tag) {
    const page = await hashtagSize(tag);
    return { ...page, ids: await storeYouTube(page.ids, "#" + tag) };
  }

  // ---------- Instagram (likes/comments refresh via yt-dlp, no login) ----------
  const ytdlp = (url) => new Promise((resolve, reject) => {
    execFile("yt-dlp", ["-J", "--no-warnings", "--socket-timeout", "20", url], { timeout: 60000, maxBuffer: 16 * 1024 * 1024 },
      (err, out) => { if (err) return reject(err); try { resolve(JSON.parse(out)); } catch (e) { reject(e); } });
  });
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));

  // Polite: one reel every 4 s, at most `max` per run.
  async function refreshInstagram({ max = 25 } = {}) {
    let ok = 0;
    for (const { post_id, url } of store.shortformIds("instagram").slice(0, max)) {
      try {
        const d = await ytdlp(url);
        store.recordShortform({
          platform: "instagram", postId: post_id, url, creator: d.channel || d.uploader_id, creatorId: d.channel || d.uploader_id,
          caption: (d.description || "").slice(0, 300), postedAt: d.timestamp || null, duration: d.duration || null,
          source: "yt-dlp", views: d.view_count ?? null, likes: d.like_count ?? null, comments: d.comment_count ?? null,
        });
        ok++;
      } catch { /* deleted or rate-limited reel: keep the last snapshot */ }
      await sleep(4000);
    }
    return ok;
  }

  // ---------- vidIQ / manual imports ----------
  /** rows: [{platform, postId, url, creator, caption, postedAt, duration, followers, views, likes, comments, breakout}] */
  function importPosts(rows, source) {
    for (const r of rows) {
      store.recordShortform({ ...r, creatorId: r.creatorId || r.creator, source });
      // vidIQ reports views ÷ creator median, so the median is recoverable.
      if (r.breakout && r.views) store.setCreator(r.platform, r.creatorId || r.creator, r.views / r.breakout, r.followers ?? null);
    }
    return rows.length;
  }

  // ---------- ranking ----------
  function ranked({ platform = null, sinceDays = 30, limit = 50, ids = null, seeds = [] } = {}) {
    const only = ids ? new Set(ids) : null;
    // No ids: only what the saved search terms (or imports) found, not one-off searches.
    const saved = new Set(store.sfQueries());
    const keep = (p) => only ? only.has(p.post_id) : p.source !== "youtube-api" || saved.has(p.query);
    const rows = store.shortformPosts(platform, sinceDays).filter(keep).map(p => {
      const metric = p.views != null ? p.views : p.likes;
      const breakout = p.creator_median && metric != null
        ? (p.views != null ? p.views / p.creator_median : null) : null;
      const ageH = p.posted_at ? Math.max(1, (nowS() - p.posted_at) / 3600) : null;
      const vph = p.views != null && ageH ? p.views / ageH : null;
      const engagement = p.views ? ((p.likes || 0) + (p.comments || 0)) / p.views : null;
      return { ...p, format: categorizeFormat(p.caption || ""), breakout, vph, engagement, score: workingScore({ breakout, vph, engagement }) };
    });
    // Instagram without views: breakout by likes vs that creator's other reels we have.
    const byCreator = {};
    for (const r of rows) if (r.views == null && r.likes != null) (byCreator[r.creator_id] ||= []).push(r.likes);
    for (const r of rows) if (r.views == null && r.likes != null && byCreator[r.creator_id].length >= 3) {
      const m = median(byCreator[r.creator_id]);
      r.breakout = m ? r.likes / m : null;
      r.breakoutBy = "likes";
      r.score = workingScore({ breakout: r.breakout, vph: null, engagement: null });
    }
    const ok = rows.filter(r => r.score != null);
    const topics = topicsFor(ok.map(r => r.caption), seeds);
    for (const r of ok) r.topic = matchTopic(r.caption, topics.list);
    return ok.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  /** Posts and average/best working score per category, best average first. */
  // Categories with fewer than MIN_CATEGORY_POSTS posts rank after the rest (an average of 2 says little); "Other" goes last.
  const MIN_CATEGORY_POSTS = 3;
  const rank = (c) => c.category === OTHER ? 2 : c.posts < MIN_CATEGORY_POSTS ? 1 : 0;
  /** Topics found in these captions (words many titles share), ignoring the searched words. Any subject, no setup. */
  function topicsFor(captions, seeds) {
    const list = suggestTopics(captions, seeds, { max: AUTO_TOPICS })
      .map(t => ({ name: t.topic[0].toUpperCase() + t.topic.slice(1), keywords: t.keywords }));
    return { list };
  }

  /** Posts and average/best working score per group of `key` ("topic" or "format"). */
  function categoryStats(rows, key) {
    const by = {};
    for (const r of rows) (by[r[key]] ||= []).push(r.score);
    return Object.entries(by).map(([category, scores]) => ({
      category, posts: scores.length,
      avgScore: Math.round(scores.reduce((a, b) => a + b, 0) / scores.length),
      topScore: Math.max(...scores),
    })).sort((a, b) => rank(a) - rank(b) || b.avgScore - a.avgScore || b.posts - a.posts);
  }

  /** What the top posts have in common: duration, hashtags, title words. */
  function patterns(rows, seeds = []) {
    const top = rows.slice(0, 25);
    const count = (arr) => Object.entries(arr.reduce((m, k) => (m[k] = (m[k] || 0) + 1, m), {})).sort((a, b) => b[1] - a[1]);
    const caps = top.map(r => (r.caption || "").toLowerCase());
    const seedWords = seeds.join(" ").toLowerCase().split(/\s+/);
    const STOP = new Set("the a an and or of to in on for with is are you your this that it my i me how what why".split(" ").concat(seedWords));
    return {
      sample: top.length,
      medianDurationSec: median(top.map(r => r.duration).filter(x => x != null)),
      topHashtags: count(caps.flatMap(c => c.match(/#[\w]+/g) || [])).slice(0, 12),
      topWords: count(caps.flatMap(c => c.replace(/#[\w]+/g, "").match(/[a-z][a-z']{2,}/g) || []).filter(w => !STOP.has(w))).slice(0, 15),
      byPlatform: count(top.map(r => r.platform)),
    };
  }

  async function crawl() {
    const queries = store.sfQueries();
    const report = { youtube: {}, instagramRefreshed: 0 };
    for (const q of queries) {
      try { report.youtube[q] = await crawlYouTube(q); } catch (e) { report.youtube[q] = "error: " + e.message.slice(0, 100); }
    }
    report.instagramRefreshed = await refreshInstagram();
    return report;
  }

  return { crawl, crawlYouTube, fetchYouTube, fetchLike, fetchHashtag, hashtagSize, refreshInstagram, importPosts, ranked, patterns, categoryStats };
}

module.exports = { createRadar, workingScore, matchTopic, seedQuery, parseCount, normalizeTag, parseHashtagPage, parseIgTagSearch, parseIgTagInfo, OTHER };
