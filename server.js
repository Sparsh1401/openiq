#!/usr/bin/env node
/**
 * OpenIQ — free local YouTube growth dashboard (vidIQ alternative).
 * Zero npm deps. Node 20+ (uses global fetch). Binds 127.0.0.1 only.
 *
 * Data sources:
 *  - YouTube Data API v3 (user's key, quota-tracked + cached)
 *  - Google/YouTube suggest endpoint (free autocomplete)
 *  - YouTube watch page HTML (tag extraction, same method as vidIQ's tag extractor)
 *  - yt-dlp (public Instagram/TikTok/Shorts metadata)
 */
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const PORT = process.env.PORT || 8787;
const ROOT = __dirname;
const DATA = path.join(ROOT, "data");
const PUB = path.join(ROOT, "public");

// ---------- config ----------
function readConfig() {
  try { return JSON.parse(fs.readFileSync(path.join(DATA, "config.json"), "utf8")); }
  catch { return {}; }
}
function writeConfig(cfg) {
  fs.writeFileSync(path.join(DATA, "config.json"), JSON.stringify(cfg, null, 2));
}

const store = require("./db");
const oauth = require("./oauth");
const { cacheGet, cacheSet, quota, spend } = store;

// ---------- YouTube Data API ----------
const API = "https://www.googleapis.com/youtube/v3";
const API_COST = { videos: 1, channels: 1, playlistItems: 1, search: 100, videoCategories: 1 };

// Uses the API key if set, otherwise the Connect-YouTube login (same quota, no key needed).
async function yt(endpoint, params, kind) {
  const cfg = readConfig();
  const token = cfg.apiKey ? null : await oauth.youtubeToken();
  if (!cfg.apiKey && !token) throw Object.assign(new Error("no_api_key"), { code: "no_api_key" });
  const qs = new URLSearchParams(cfg.apiKey ? { ...params, key: cfg.apiKey } : params);
  const url = `${API}/${endpoint}?${qs}`;
  const res = await fetch(url, token ? { headers: { Authorization: "Bearer " + token } } : {});
  spend(API_COST[kind] || 1);
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw Object.assign(new Error(`yt_api_${res.status}: ${body.slice(0, 300)}`), { code: `yt_api_${res.status}` });
  }
  return res.json();
}

const fmtNum = (n) => (n == null ? null : Number(n));

// ---------- watch page scraping (tags) ----------
async function watchPageInfo(videoId) {
  const ck = cacheGet("scrape", "watch:" + videoId);
  if (ck) return ck;
  const res = await fetch(`https://www.youtube.com/watch?v=${videoId}&hl=en`, {
    headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", "Accept-Language": "en" },
  });
  const html = await res.text();
  let tags = [];
  const kw = html.match(/"keywords":\[((?:[^"\\]|\\.|\ "[^,])*?)\]/);
  if (kw) { try { tags = JSON.parse("[" + kw[1] + "]"); } catch {} }
  if (!tags.length) {
    const meta = html.match(/<meta name="keywords" content="([^"]*)"/);
    if (meta) tags = meta[1].split(",").map(s => s.trim()).filter(Boolean);
  }
  const channelId = (html.match(/"channelId":"(UC[^"]+)"/) || [])[1] || null;
  const out = { tags, channelId };
  cacheSet("scrape", "watch:" + videoId, out);
  return out;
}

// ---------- suggest (free autocomplete) ----------
async function suggest(q) {
  const url = `https://suggestqueries.google.com/complete/search?client=firefox&ds=yt&q=${encodeURIComponent(q)}`;
  const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
  const j = await res.json().catch(() => [q, []]);
  return Array.isArray(j[1]) ? j[1] : [];
}

// ---------- parsing helpers ----------
function parseVideoId(input) {
  let m = String(input || "").trim().match(/(?:v=|\/shorts\/|youtu\.be\/|\/embed\/|\/v\/)([\w-]{11})/);
  if (m) return m[1];
  if (/^[\w-]{11}$/.test(String(input).trim())) return String(input).trim();
  return null;
}
function parseChannelRef(input) {
  const s = String(input || "").trim();
  let m = s.match(/channel\/(UC[\w-]{22})/); if (m) return { id: m[1] };
  m = s.match(/@([\w.-]+)/); if (m) return { handle: "@" + m[1] };
  m = s.match(/c\/([\w.-]+)/); if (m) return { handle: "@" + m[1] };
  if (s.startsWith("@")) return { handle: s };
  return null;
}
const HOURS_IN = (iso) => Math.max(1, (Date.now() - new Date(iso).getTime()) / 3.6e6);

// VPH — mirrors vidIQ's client logic (module 58551): views / hours since publish,
// only meaningful while the video is younger than 7 days (168 h).
// Older videos: use our own snapshot taken 12–168 h ago (vidIQ's method ②).
function vphOf(views, publishedAt, videoId) {
  const h = HOURS_IN(publishedAt);
  if (h <= 168) return { vph: views / h, hours: h, note: null };
  const hist = videoId ? store.historicalVph(videoId, views) : null;
  if (hist != null) return { vph: hist, hours: h, note: "recent VPH from our own snapshot history" };
  return { vph: null, hours: h, note: "older than 7 days and no snapshot 12–168 h old yet — track the channel to build history" };
}
function outlierMultiple(views, medianViews) {
  return medianViews > 0 ? views / medianViews : null;
}
function median(arr) {
  const a = arr.filter(Number.isFinite).sort((x, y) => x - y);
  if (!a.length) return 0;
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// ---------- SEO scorecard (OpenIQ's transparent heuristic) ----------
function scorecard({ title, description, tags, keyword, stats, captions, definition, durationSec, vph, outlier }) {
  const kw = (keyword || "").toLowerCase().trim();
  const inTitle = kw && title.toLowerCase().includes(kw);
  const titleFront = kw && title.toLowerCase().indexOf(kw) >= 0 && title.toLowerCase().indexOf(kw) <= Math.max(10, title.length * 0.4);
  const desc = description || "";
  const descHead = desc.slice(0, 125).toLowerCase();
  const eng = stats && stats.views ? ((stats.likes + stats.comments) / stats.views) : 0;
  const isShort = durationSec != null && durationSec <= 61;
  const checks = [
    { id: "title_length", label: "Title is 8–70 characters", pass: title.length >= 8 && title.length <= 70, weight: 10, detail: `${title.length} chars` },
    { id: "title_keyword", label: "Focus keyword in title, front-loaded", pass: titleFront, weight: 10, detail: inTitle ? "present" : kw ? "missing" : "no keyword given" },
    { id: "desc_length", label: "Description ≥ 250 characters", pass: desc.length >= 250, weight: 10, detail: `${desc.length} chars` },
    { id: "desc_keyword", label: "Keyword in first 125 chars of description", pass: !!(kw && descHead.includes(kw)), weight: 10, detail: kw ? (descHead.includes(kw) ? "present" : "not in opening") : "no keyword given" },
    { id: "tags_count", label: "Has at least 5 tags", pass: tags.length >= 5, weight: 10, detail: `${tags.length} tags` },
    { id: "tags_keyword", label: "Keyword present in tags", pass: !!(kw && tags.some(t => t.toLowerCase().includes(kw))), weight: 10, detail: tags.length ? "checked" : "no tags" },
    { id: "captions", label: "Captions available", pass: !!captions, weight: 5, detail: captions ? "yes" : "no" },
    { id: "hd", label: "HD or better (≥720p)", pass: definition === "hd" || definition === "uhd", weight: 5, detail: definition || "unknown" },
    { id: "duration", label: isShort ? "Shorts-length (≤60s)" : "Long-form duration ≥ 60s", pass: durationSec == null ? false : isShort ? durationSec <= 61 : durationSec >= 60, weight: 5, detail: durationSec != null ? `${durationSec}s` : "unknown" },
    { id: "engagement", label: "Engagement ≥ 4% ((likes+comments)/views)", pass: eng >= 0.04, weight: 10, detail: (eng * 100).toFixed(2) + "%" },
    { id: "outlier", label: "Outperforms channel median (≥ 1.5×)", pass: outlier != null && outlier >= 1.5, weight: 10, detail: outlier != null ? `${outlier.toFixed(2)}× channel median` : "channel data unavailable" },
    { id: "vph", label: "Healthy views/hour for age (≥10 VPH or 1.5× median)", pass: (vph != null && vph >= 10) || (outlier != null && outlier >= 1.5), weight: 5, detail: vph != null ? `${Math.round(vph)} VPH` : "n/a" },
  ];
  const score = checks.reduce((s, c) => s + (c.pass ? c.weight : 0), 0);
  const grade = score >= 70 ? "green" : score >= 40 ? "yellow" : "red";
  return { score, grade, checks, method: "OpenIQ transparent heuristic (weights shown). vidIQ's exact server weights are proprietary; ours are visible and editable in server.js." };
}

// ---------- channel videos ----------
async function channelUploads(channelId, max = 100) {
  const ch = await yt("channels", { part: "snippet,statistics,contentDetails", id: channelId }, "channels");
  const c = ch.items && ch.items[0];
  if (!c) throw Object.assign(new Error("channel not found"), { code: "not_found" });
  const upPlaylist = c.contentDetails.relatedPlaylists.uploads;
  const vids = [];
  let page = null;
  while (vids.length < max) {
    const pl = await yt("playlistItems", { part: "contentDetails", playlistId: upPlaylist, maxResults: 50, ...(page ? { pageToken: page } : {}) }, "playlistItems");
    vids.push(...pl.items.map(i => i.contentDetails.videoId));
    page = pl.nextPageToken;
    if (!page) break;
  }
  const list = vids.slice(0, max);
  const out = [];
  for (let i = 0; i < list.length; i += 50) {
    const batch = list.slice(i, i + 50);
    const v = await yt("videos", { part: "snippet,statistics,contentDetails", id: batch.join(",") }, "videos");
    out.push(...v.items.map(item => ({
      videoId: item.id,
      title: item.snippet.title,
      publishedAt: item.snippet.publishedAt,
      views: fmtNum(item.statistics.viewCount) || 0,
      likes: fmtNum(item.statistics.likeCount) || 0,
      comments: fmtNum(item.statistics.commentCount) || 0,
      durationSec: iso8601ToSec(item.contentDetails.duration),
      thumbnail: (item.snippet.thumbnails && (item.snippet.thumbnails.medium || item.snippet.thumbnails.default) || {}).url,
    })));
  }
  const channel = {
    id: c.id, title: c.snippet.title, subs: fmtNum(c.statistics.subscriberCount),
    totalViews: fmtNum(c.statistics.viewCount), videoCount: fmtNum(c.statistics.videoCount),
    thumbnail: (c.snippet.thumbnails && c.snippet.thumbnails.default || {}).url,
  };
  store.recordChannel(channel);
  store.recordVideos(out.map(v => ({ ...v, channelId: c.id })));
  return { channel, videos: out };
}
function iso8601ToSec(d) {
  const m = String(d).match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  return m ? (+(m[1] || 0) * 3600 + +(m[2] || 0) * 60 + +(m[3] || 0)) : null;
}

// decorate videos with vph + outlier vs channel median
function decorateVideos(videos) {
  const med = median(videos.map(v => v.views));
  for (const v of videos) {
    const { vph } = vphOf(v.views, v.publishedAt, v.videoId);
    v.vph = vph;
    v.outlier = outlierMultiple(v.views, med);
    v.engagement = v.views ? (v.likes + v.comments) / v.views : 0;
  }
  videos.channelMedianViews = med;
  return videos;
}

// ---------- keyword research ----------
// Demand of one keyword = typing effort: how few letters someone has to type before YouTube
// autocomplete offers the whole keyword, and how high it sits then. Autocomplete ranks by how
// often people search, so popular keywords surface early. Free (autocomplete only).
// Checked 2026-12-12 against vidIQ's estimated monthly searches for 4 GTA 6 keywords
// (325M / 34M / 4.0M / 1.4M a month): effort 2.0 / 2.3 / 7.1 / 8.2, same order.
const DEMAND_PER_LETTER = 6;   // demand points lost per extra letter needed
const DEMAND_PER_RANK = 0.6;   // per place below the top suggestion
const DEMAND_NOT_SUGGESTED = 15;
async function typingEffort(term) {
  const want = term.toLowerCase().trim();
  const prefixes = Array.from({ length: want.length }, (_, i) => want.slice(0, i + 1));
  for (let i = 0; i < prefixes.length; i += 4) { // 4 prefixes at a time, stop at the first hit
    const lists = await Promise.all(prefixes.slice(i, i + 4).map(p => suggest(p).catch(() => [])));
    for (let j = 0; j < lists.length; j++) {
      const rank = lists[j].map(t => t.toLowerCase()).indexOf(want);
      if (rank >= 0) return { letters: i + j + 1, rank };
    }
  }
  return null;
}
async function termDemandOf(term) {
  const e = await typingEffort(term);
  if (!e) return { demand: DEMAND_NOT_SUGGESTED, effort: null };
  const demand = Math.round(Math.max(DEMAND_NOT_SUGGESTED, Math.min(100, 100 - (e.letters - 1) * DEMAND_PER_LETTER - e.rank * DEMAND_PER_RANK)));
  return { demand, effort: e };
}
async function keywordResearch(seed, { maxScore = 8 } = {}) {
  seed = seed.trim();
  if (!seed) throw Object.assign(new Error("seed required"), { code: "bad_request" });

  // 1) autocomplete expansion (free): seed + alphabet + question prefixes
  const expansions = [seed];
  for (const ch of "abcdefghijklmnopqrstuvwxyz") expansions.push(seed + " " + ch);
  const sug = await Promise.all(expansions.map(s => suggest(s).catch(() => [])));
  const seen = new Set();
  const all = [];
  for (const list of sug) for (const t of list) {
    const low = t.toLowerCase();
    if (!seen.has(low)) { seen.add(low); all.push({ term: t, autocompleteHit: true }); }
  }
  const hitCount = all.length;
  const { demand } = await termDemandOf(seed);

  // related keywords ranked by autocomplete presence order (most "search-shaped" first)
  const related = all.filter(k => k.term.toLowerCase() !== seed.toLowerCase()).slice(0, 40);

  // 2) score top N against live search results (100 units each — budgeted)
  const toScore = [seed, ...related.slice(0, maxScore - 1).map(k => k.term)];
  const scored = [];
  for (const term of toScore) {
    const ck = cacheGet("keywords", "kw2:" + term);
    if (ck) { scored.push(ck); continue; }
    let rec;
    const { demand: termDemand, effort } = await termDemandOf(term);
    try {
      const s = await yt("search", { part: "snippet", q: term, type: "video", maxResults: 20 }, "search");
      const ids = s.items.map(i => i.id.videoId).filter(Boolean);
      let results = [];
      if (ids.length) {
        const v = await yt("videos", { part: "statistics,snippet,contentDetails", id: ids.join(",") }, "videos");
        results = v.items.map(i => ({
          views: fmtNum(i.statistics.viewCount) || 0,
          subs: null, publishedAt: i.snippet.publishedAt,
          durationSec: iso8601ToSec(i.contentDetails.duration),
        }));
      }
      const viewsArr = results.map(r => r.views);
      const medViews = median(viewsArr);
      const ageH = median(results.map(r => HOURS_IN(r.publishedAt)));
      const freshDominance = ageH ? Math.max(0, 1 - Math.min(ageH, 8760) / 8760) : 0; // 1 = top results fresh
      // competition proxy: strong top results = hard to rank
      const compViews = Math.min(100, Math.round(Math.log10(1 + medViews) * (100 / 7))); // 1M views ≈ 86
      const competition = Math.round(Math.min(100, compViews * 0.75 + freshDominance * 25));
      rec = { term, demand: termDemand, typedLetters: effort ? effort.letters : null, suggestRank: effort ? effort.rank : null, competition, medViews, resultCount: results.length,
        // vidIQ's exact server formula, recovered from live MCP data 2026-12-12:
        // overall = 0.6 * volume + 0.4 * (100 - competition)
        opportunity: Math.round(Math.min(100, termDemand * 0.6 + (100 - competition) * 0.4)),
        method: "demand = how few letters you type before YouTube autocomplete suggests the keyword (popular searches surface earlier); competition = median top-result views + freshness; opportunity uses vidIQ's recovered formula overall = 0.6×volume + 0.4×(100−competition), with our public-data estimates as inputs." };
      cacheSet("keywords", "kw2:" + term, rec);
      store.recordKeyword("openiq", rec);
    } catch (e) { rec = { term, demand: termDemand, error: String(e.message).slice(0, 120) }; }
    scored.push(rec);
  }
  return { seed, autocompleteHits: hitCount, demand, related: related.slice(0, 25), scored };
}

// ---------- API routes ----------
async function routeAnalyzeVideo(body) {
  const id = parseVideoId(body.url);
  if (!id) throw Object.assign(new Error("bad video url"), { code: "bad_request" });
  const v = await yt("videos", { part: "snippet,statistics,contentDetails,status", id }, "videos");
  const item = v.items && v.items[0];
  if (!item) throw Object.assign(new Error("video not found"), { code: "not_found" });
  const channelId = item.snippet.channelId;
  const captions = item.contentDetails.caption === "true";
  const wp = await watchPageInfo(id).catch(() => ({ tags: [], channelId }));
  const tags = (item.snippet.tags && item.snippet.tags.length ? item.snippet.tags : wp.tags) || [];
  const views = fmtNum(item.statistics.viewCount) || 0;
  const { vph, note } = vphOf(views, item.snippet.publishedAt, id);
  store.recordVideos([{ videoId: id, views, likes: fmtNum(item.statistics.likeCount) || 0,
    comments: fmtNum(item.statistics.commentCount) || 0, channelId, title: item.snippet.title, publishedAt: item.snippet.publishedAt }]);

  // channel context for outlier
  let outlier = null, channel = null;
  try {
    const ch = await channelUploads(channelId, 50);
    channel = ch.channel;
    const med = median(ch.videos.map(x => x.views));
    outlier = outlierMultiple(views, med);
  } catch {}

  const card = scorecard({
    title: item.snippet.title,
    description: item.snippet.description,
    tags, keyword: body.keyword || "",
    stats: { views, likes: fmtNum(item.statistics.likeCount) || 0, comments: fmtNum(item.statistics.commentCount) || 0 },
    captions, definition: item.contentDetails.definition,
    durationSec: iso8601ToSec(item.contentDetails.duration),
    vph, outlier,
  });
  return {
    video: {
      videoId: id, title: item.snippet.title, channelTitle: item.snippet.channelTitle, channelId,
      publishedAt: item.snippet.publishedAt, views, likes: fmtNum(item.statistics.likeCount) || 0,
      comments: fmtNum(item.statistics.commentCount) || 0, durationSec: iso8601ToSec(item.contentDetails.duration),
      thumbnail: (item.snippet.thumbnails && (item.snippet.thumbnails.medium || item.snippet.thumbnails.default) || {}).url,
      vph, vphNote: note, outlier, tags,
    },
    channel, scorecard: card,
  };
}

async function routeChannel(body) {
  const ref = parseChannelRef(body.url);
  if (!ref) throw Object.assign(new Error("bad channel url or handle"), { code: "bad_request" });
  let id = ref.id;
  if (!id) {
    const ch = await yt("channels", { part: "id", forHandle: ref.handle }, "channels");
    id = ch.items && ch.items[0] && ch.items[0].id;
    if (!id) throw Object.assign(new Error("channel not found"), { code: "not_found" });
  }
  const { channel, videos } = await channelUploads(id, body.max || 100);
  decorateVideos(videos);
  const sorted = [...videos].sort((a, b) => (b.outlier || 0) - (a.outlier || 0));
  return {
    channel, channelMedianViews: videos.channelMedianViews, videos,
    outliers: sorted.slice(0, 12),
    topVph: [...videos].filter(v => v.vph != null).sort((a, b) => b.vph - a.vph).slice(0, 10),
  };
}

async function routeTrending(body) {
  const region = (body.region || "US").toUpperCase();
  const ck = cacheGet("trending", "tr:" + region);
  if (ck) return ck;
  const v = await yt("videos", { part: "snippet,statistics,contentDetails", chart: "mostPopular", regionCode: region, maxResults: 50 }, "videos");
  const vids = v.items.map(item => ({
    videoId: item.id, title: item.snippet.title, channelTitle: item.snippet.channelTitle,
    publishedAt: item.snippet.publishedAt, views: fmtNum(item.statistics.viewCount) || 0,
    likes: fmtNum(item.statistics.likeCount) || 0, durationSec: iso8601ToSec(item.contentDetails.duration),
    thumbnail: (item.snippet.thumbnails && (item.snippet.thumbnails.medium || item.snippet.thumbnails.default) || {}).url,
  }));
  store.recordVideos(vids);
  decorateVideos(vids);
  const out = { region, videos: vids.sort((a, b) => b.vph - a.vph || b.views - a.views) };
  cacheSet("trending", "tr:" + region, out);
  return out;
}

async function routeKeywords(body) {
  return keywordResearch(body.seed || "", { maxScore: Math.min(Number(body.max) || 8, 12) });
}

// vidIQ bridge: real vidIQ keyword data through the hosted MCP server.
// One vidIQ MCP tool call with your key; returns the tool's structuredContent.
async function vidiqTool(name, args) {
  const cfg = readConfig();
  if (!cfg.vidiqKey) throw Object.assign(new Error("no_vidiq_key"), { code: "no_vidiq_key" });
  const r = await fetch("https://mcp.vidiq.com/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Accept": "application/json, text/event-stream", "Authorization": "Bearer " + cfg.vidiqKey },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await r.text();
  const dataLines = text.split("\n").filter(l => l.startsWith("data:")).map(l => l.slice(5).trim());
  let payload = null;
  for (let i = dataLines.length - 1; i >= 0; i--) { try { const j = JSON.parse(dataLines[i]); if (j.result || j.error) { payload = j; break; } } catch {} }
  if (!payload) throw Object.assign(new Error("vidiq mcp: no response"), { code: "vidiq_error" });
  if (payload.error) throw Object.assign(new Error("vidiq mcp: " + JSON.stringify(payload.error).slice(0, 200)), { code: "vidiq_error" });
  const sc = payload.result && payload.result.structuredContent;
  if (!sc) throw Object.assign(new Error("vidiq mcp: unexpected response shape"), { code: "vidiq_error" });
  return sc;
}

// Keep every paid vidIQ result permanently, cached or not (the cache itself expires after 24 h).
function rememberVidiq(out) {
  for (const k of [out.seedKeyword && { term: out.seedKeyword.keyword, volume: out.seedKeyword.volume, competition: out.seedKeyword.competition, overall: out.seedKeyword.overall, estimatedMonthlySearch: out.seedKeyword.estimatedMonthlySearch }, ...out.related].filter(Boolean)) {
    store.recordKeywordDaily("vidiq", { term: k.term, demand: k.volume, competition: k.competition, opportunity: k.overall, estMonthly: k.estimatedMonthlySearch });
  }
}
// Costs 20 vidIQ credits per seed (measured 2026-12-12); cached 24 h.
async function routeVidiqKeyword(body) {
  const seed = String(body.seed || "").trim();
  if (!seed) throw Object.assign(new Error("seed required"), { code: "bad_request" });
  const ck = cacheGet("keywords", "vidiq:" + seed);
  if (ck) { rememberVidiq(ck); return { ...ck, cached: true }; }
  const sc = await vidiqTool("vidiq_keyword_research", { mode: "research", keyword: seed, includeRelated: true, limit: 10 });
  const out = {
    seed: sc.seedKeyword ? sc.seedKeyword.keyword : seed,
    seedKeyword: sc.seedKeyword || null,
    related: (sc.relatedKeywords || []).map(k => ({
      term: k.keyword, volume: k.volume, competition: k.competition, overall: k.overall,
      estimatedMonthlySearch: k.estimatedMonthlySearch, growthPct: k.searchDemandGrowthPct,
    })),
  };
  cacheSet("keywords", "vidiq:" + seed, out);
  rememberVidiq(out);
  return { ...out, cached: false };
}

async function routeCrossPost(body) {
  const url = String(body.url || "").trim();
  if (!/^https?:\/\//.test(url)) throw Object.assign(new Error("bad url"), { code: "bad_request" });
  const ck = cacheGet("xpost", url);
  if (ck) return ck;
  const out = await new Promise((resolve, reject) => {
    execFile("yt-dlp", ["-J", "--no-warnings", "--no-playlist", "--playlist-items", "1", url], { timeout: 60000, maxBuffer: 32 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return reject(Object.assign(new Error("yt-dlp: " + String(err.message).split("\n")[0].slice(0, 200)), { code: "xpost_failed" }));
        try { resolve(JSON.parse(stdout)); } catch (e) { reject(Object.assign(new Error("yt-dlp parse failed"), { code: "xpost_failed" })); }
      });
  });
  const info = {
    platform: (out.extractor || "").split(":")[0], title: out.title, uploader: out.uploader || out.channel,
    views: out.view_count, likes: out.like_count, comments: out.comment_count,
    durationSec: out.duration, uploadedAt: out.upload_date ? out.upload_date.replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3") : null,
    description: (out.description || "").slice(0, 500),
    hashtags: (out.description || "").match(/#[\w]+/g) || (out.tags || []).slice(0, 20),
    webpageUrl: out.webpage_url,
    vphNote: out.view_count && out.upload_date ? "views/hour = " + Math.round(out.view_count / Math.max(1, (Date.now() - new Date(out.upload_date.replace(/(\d{4})(\d{2})(\d{2})/, "$1-$2-$3")).getTime()) / 3.6e6)) : null,
  };
  cacheSet("xpost", url, info);
  return info;
}

// ---------- tracked list + history ----------
async function routeTrack(body) {
  const kind = body.kind;
  let ref = String(body.ref || "").trim(), title = null;
  if (kind === "channel") {
    const r = await routeChannel({ url: ref, max: 50 });
    ref = r.channel.id; title = r.channel.title;
  }
  store.track(kind, ref, title);
  return { tracked: store.tracked() };
}
async function routeUntrack(body) { store.untrack(body.kind, String(body.ref || "")); return { tracked: store.tracked() }; }
async function routeTracked() { return { tracked: store.tracked(), db: store.stats() }; }
async function routeHistory(body) {
  const kind = body.kind, ref = String(body.ref || "").trim();
  if (!store.history[kind]) throw Object.assign(new Error("kind must be video|channel|keyword"), { code: "bad_request" });
  return { kind, ref, points: store.history[kind](kind === "video" ? (parseVideoId(ref) || ref) : ref) };
}

// Every 6 h while the server runs: snapshot tracked channels (~3 units each, 50 latest uploads).
// Tracked keywords are snapshotted when researched; re-scoring them costs 100 units each, so not automatic.
const SNAPSHOT_EVERY_MS = 6 * 3600 * 1000;
async function snapshotTracked() {
  const results = [];
  for (const t of store.tracked().filter(x => x.kind === "channel")) {
    try { await channelUploads(t.ref, 50); results.push({ ref: t.ref, ok: true }); }
    catch (e) { results.push({ ref: t.ref, ok: false, error: e.message }); }
  }
  return { snapshotted: results, db: store.stats() };
}
setInterval(() => { snapshotTracked().catch(e => console.error("snapshot job failed:", e.message)); }, SNAPSHOT_EVERY_MS).unref();

// ---------- short-form radar ----------
const { normalizeTag, parseIgTagInfo, parseIgTagSearch } = require("./shortform");
const radar = require("./shortform").createRadar({ yt, store, median, iso8601ToSec });
/**
 * Radar ranking. With `seed` (a video id/link): Shorts like that video, its own channel left out. With `q`: any topic, fetched live from YouTube (≈101 units + creator medians),
 * reused for 6 h. Without: everything the scheduled crawl collected. Topics come from the results.
 */
async function routeRadar(body) {
  let q = String(body.q || "").trim().slice(0, 100);
  let ids = null, seedChannel = null;
  const seed = body.seed ? parseVideoId(body.seed) : null;
  if (body.seed && !seed) throw Object.assign(new Error("seed must be a YouTube video id or link"), { code: "bad_request" });
  const rawTag = body.hashtag || (q.startsWith("#") ? q : null);
  const tag = rawTag ? normalizeTag(rawTag) : null;
  if (rawTag && !tag) throw Object.assign(new Error("hashtag must be one word, letters, numbers or _"), { code: "bad_request" });
  let hashtag = null;
  if (tag) { // hashtag search: YouTube's /hashtag page (0 units) + stats for its Shorts (≈1 unit), reused 6 h
    const key = "radar-tag:" + tag;
    let hit = cacheGet("radar-search", key);
    if (!hit) { hit = await radar.fetchHashtag(tag); cacheSet("radar-search", key, hit); }
    const ig = cacheGet("ig-hashtag", tag); // saved by the extension when you open the tag on instagram.com
    q = "#" + tag; ids = hit.ids.concat(ig ? ig.postIds : []);
    hashtag = { tag, videos: hit.videos, channels: hit.channels, instagram: ig ? { mediaCount: ig.mediaCount, related: ig.related, at: ig.at } : null };
  } else if (seed) { // "more like this video": terms from the seed's title + tags (≈101 units, reused 6 h)
    const key = "radar-seed:" + seed;
    let hit = cacheGet("radar-search", key);
    if (!hit) { hit = await radar.fetchLike(seed); cacheSet("radar-search", key, hit); }
    ({ q, seedChannel, ids } = hit);
  } else if (q) {
    const key = "radar:" + q.toLowerCase();
    ids = cacheGet("radar-search", key);
    if (!ids) { ids = await radar.fetchYouTube(q); cacheSet("radar-search", key, ids); }
  }
  const seeds = q ? [q] : store.sfQueries();
  const all = radar.ranked({ platform: hashtag ? body.platform || null : q ? "youtube" : body.platform || null, sinceDays: Number(body.days) || 30, limit: 500, ids, seeds });
  const rows = all.filter(r => (!body.topic || r.topic === body.topic) && (!body.format || r.format === body.format)
      && (!seed || (r.post_id !== seed && r.creator_id !== seedChannel)))
    .slice(0, Math.min(Number(body.limit) || 50, 200));
  const patterns = radar.patterns(rows, seeds);
  if (hashtag) hashtag.related = await relatedHashtags(tag, patterns.topHashtags);
  return { q, seed, hashtag, posts: rows, patterns, topics: radar.categoryStats(all, "topic"), formats: radar.categoryStats(all, "format"),
    queries: store.sfQueries(), db: store.stats() };
}
/** Hashtags the top posts use beside `tag`, with their YouTube size (free page reads, cached 12 h). */
async function relatedHashtags(tag, topHashtags, max = 8) {
  const tags = topHashtags.map(([h, n]) => [normalizeTag(h), n]).filter(([h]) => h && h !== tag).slice(0, max);
  return Promise.all(tags.map(async ([h, posts]) => {
    const size = await radar.hashtagSize(h).catch(() => null);
    return { tag: h, posts, videos: size && size.videos, channels: size && size.channels };
  }));
}
/**
 * From the extension on instagram.com, once per answer the hashtag page loads: {tag, info: Instagram JSON with posts,
 * search?: tags/search answer}. Each batch is added to what was saved for the tag before (kept 7 days).
 */
function routeIgHashtagSave(body) {
  const tag = normalizeTag(body.tag);
  if (!tag) throw Object.assign(new Error("tag required"), { code: "bad_request" });
  const { mediaCount, posts } = parseIgTagInfo(body.info);
  const found = parseIgTagSearch(body.search).filter(r => r.tag !== tag);
  radar.importPosts(posts.map(p => ({ ...p, query: "#" + tag })), "ig-extension");
  const old = cacheGet("ig-hashtag", tag) || { postIds: [], related: [], mediaCount: null };
  const saved = { tag, mediaCount: mediaCount ?? old.mediaCount, related: found.length ? found : old.related,
    postIds: [...new Set([...old.postIds, ...posts.map(p => p.postId)])], at: Date.now() };
  cacheSet("ig-hashtag", tag, saved);
  return { tag, mediaCount: saved.mediaCount, added: posts.length, posts: saved.postIds.length, related: saved.related };
}
async function routeRadarQuery(body) {
  const q = String(body.query || "").trim();
  if (!q) throw Object.assign(new Error("query required"), { code: "bad_request" });
  if (body.remove) store.removeSfQuery(q); else store.addSfQuery(q);
  return { queries: store.sfQueries() };
}
async function routeRadarImport(body) {
  if (!Array.isArray(body.posts)) throw Object.assign(new Error("posts[] required"), { code: "bad_request" });
  return { imported: radar.importPosts(body.posts, String(body.source || "manual")) };
}
// Short-form crawl every 6 h (≈100 units per query; Instagram reels re-read politely via yt-dlp).
// Off when config.json has "autoCrawl": false; the radar-crawl route still runs it on demand.
setInterval(() => {
  if (readConfig().autoCrawl === false) return;
  radar.crawl().catch(e => console.error("radar crawl failed:", e.message));
}, SNAPSHOT_EVERY_MS).unref();

// ---------- publish (Instagram Reel + YouTube) ----------
const publisher = require("./publish");
const cover = require("./cover");

// ---------- grow: competitors, my channel, ideas, writing, comments, thumbnails ----------
const compete = require("./compete").createCompete({ yt, store, median });
const analytics = require("./analytics").createAnalytics({ oauth, channelUploads, yt });
const ai = require("./ai").createAi(readConfig);
const writer = require("./writer");
const write = writer.createWriter({ ai, suggest, videoTitles: store.videoTitles });
const commentInsights = require("./comments").createComments({ yt, ai });
const thumbs = require("./thumbscore").createThumbScore({ parseVideoId });
const ideas = require("./ideas").createIdeas({ store, radar });
// Competitor feeds every hour: RSS is free, new uploads cost 1 unit per 50.
setInterval(() => { compete.check().catch(e => console.error("competitor check failed:", e.message)); }, 3600 * 1000).unref();

// Keep the YouTube login fresh, and notice an ended one early. Free: token refreshes use no quota.
const keepLogin = () => oauth.keepAlive().catch(e => console.error("YouTube login check:", e.message));
keepLogin();
setInterval(keepLogin, 6 * 3600 * 1000).unref();

async function routeCompetitorAdd(body) {
  const r = await routeChannel({ url: body.url, max: 50 });
  store.track("channel", r.channel.id, r.channel.title);
  compete.evaluate(r.channel.id);
  return compete.overview();
}
const needVideo = (input) => { const id = parseVideoId(input);
  if (!id) throw Object.assign(new Error("paste a YouTube video URL"), { code: "bad_request" }); return id; };

// ---------- imported Shorts benchmarks ----------
// One-time import of a research dataset, e.g. YTShorts-92K (Kaggle, CC0): {file: absolute path to its raw JSON}.
async function routeBenchImport(body) {
  const file = String(body.file || "").trim();
  if (!path.isAbsolute(file)) throw Object.assign(new Error("file must be an absolute path to the dataset JSON"), { code: "bad_request" });
  const rows = JSON.parse(await fs.promises.readFile(file, "utf8"));
  if (!Array.isArray(rows)) throw Object.assign(new Error("dataset must be a JSON array"), { code: "bad_request" });
  return store.importBenchmarks(rows.map(r => ({
    videoId: r.video_id, topic: r.topics, title: r.title, channelId: r.channel_id, username: r.username,
    country: r.country, subscribers: r.subscribers, publishedAt: r.publishedAt, duration: r.duration,
    views: r.views, likes: r.likes, comments: r.comments,
  })));
}
async function routeBenchmarks(body) {
  return store.benchStats({ topic: body.topic || null });
}

const ROUTES = {
  "competitors": () => compete.overview(),
  "competitors-add": routeCompetitorAdd,
  "competitors-remove": (b) => { store.untrack("channel", String(b.channelId || "")); return compete.overview(); },
  "competitors-check": async () => ({ results: await compete.check(), ...compete.overview() }),
  "competitors-seen": () => { store.markAlertsSeen(); return compete.overview(); },
  "mychannel": (b) => analytics.overview({ timeZone: b.timeZone || undefined }),
  "mychannel-besttime": (b) => analytics.bestTime({ timeZone: b.timeZone || undefined }),
  "mychannel-retention": (b) => analytics.retention({ videoId: needVideo(b.video) }),
  "mychannel-ctr-start": () => analytics.startCtrReports(),
  "ideas": (b) => ideas.today({ limit: Math.min(Number(b.limit) || 12, 30) }),
  "ai-status": () => ai.status(),
  "write-titles": (b) => write.titles(b),
  "write-description": (b) => write.description(b),
  "title-score": (b) => writer.scoreTitle(b.title, b.keyword),
  "comments": (b) => commentInsights.insights({ videoId: needVideo(b.url), max: b.max }),
  "thumb-score": (b) => thumbs.score(b),
  "bench-import": routeBenchImport,
  "benchmarks": routeBenchmarks,
  "oauth-status": () => oauth.status(readConfig()),
  "accounts": (b) => oauth.profiles({ fresh: !!b.fresh }),
  "oauth-disconnect": (b) => { oauth.disconnect(b.platform); return oauth.status(readConfig()); },
  "publish-probe": (b) => publisher.probe(b.file),
  "publish-ig-stage": (b) => publisher.stageInstagram({ file: b.file, caption: b.caption, thumbOffsetMs: b.thumbOffsetMs, trial: b.trial }, vidiqTool),
  "publish-ig-status": (b) => publisher.instagramStatus(b.containerId),
  "publish-ig-go": (b) => publisher.publishInstagram(b.containerId),
  "publish-yt": (b) => publisher.uploadYouTube(b),
  "publish-yt-privacy": (b) => publisher.setYouTubePrivacy(b),
  "cover-frames": (b) => cover.frames(b),
  "cover-render": (b) => cover.render(b),
  "radar": routeRadar,
  "radar-query": routeRadarQuery,
  "radar-import": routeRadarImport,
  "ig-hashtag-save": routeIgHashtagSave,
  "radar-crawl": () => radar.crawl(),
  "track": routeTrack,
  "untrack": routeUntrack,
  "tracked": routeTracked,
  "history": routeHistory,
  "snapshot": snapshotTracked,
  "analyze-video": routeAnalyzeVideo,
  "channel": routeChannel,
  "trending": routeTrending,
  "keywords": routeKeywords,
  "vidiq-keyword": routeVidiqKeyword,
  "vidiq-save": (b) => ({ id: store.saveVidiq(b) }),
  "vidiq-knowledge": (b) => ({ items: store.vidiqKnowledge(b) }),
  "reference-save": (b) => ({ saved: store.saveRef(b) }),
  "references": (b) => ({ items: store.refs(b) }),
  "crosspost": routeCrossPost,
};

// Browser login: /oauth/google/start → Google → /oauth/google ; same for meta.
async function handleOauth(req, res) {
  const u = new URL(req.url, "http://127.0.0.1:" + PORT);
  const origin = "http://127.0.0.1:" + PORT;
  const done = (msg, ok) => { res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!DOCTYPE html><meta charset="utf-8"><title>OpenIQ</title><body style="font:16px system-ui;background:#0e1116;color:#e8edf4;padding:40px">
      <h2>${ok ? "Connected ✓" : "Login failed"}</h2><p>${String(msg).replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";")}</p>
      <p><a style="color:#4d9fff" href="${origin}/">Back to OpenIQ</a></p></body>`); };
  try {
    if (u.pathname === "/oauth/google/start") { res.writeHead(302, { Location: oauth.googleStartUrl(origin, u.searchParams.get("back") || "") }); return res.end(); }
    if (u.pathname === "/oauth/meta/start") { res.writeHead(302, { Location: oauth.metaStartUrl(origin, readConfig()) }); return res.end(); }
    const q = Object.fromEntries(u.searchParams);
    if (q.error) return done(q.error_description || q.error, false);
    if (u.pathname === "/oauth/google") {
      const r = await oauth.googleCallback(q);
      if (r.back) { res.writeHead(302, { Location: origin + "/#" + r.back }); return res.end(); }
      return done("YouTube: " + r.name, true);
    }
    if (u.pathname === "/oauth/meta") return done("Instagram: " + await oauth.metaCallback(q, readConfig()), true);
    res.writeHead(404); res.end("not found");
  } catch (e) { done(e.message, false); }
}

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };

const ALLOWED_ORIGIN = new RegExp(`^(http://(127\\.0\\.0\\.1|localhost):${PORT}|chrome-extension://[a-p]{32})$`);
const server = http.createServer(async (req, res) => {
  const send = (code, obj) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
  // settings + quota are local-only endpoints
  if (req.method === "GET" && req.url.startsWith("/oauth/")) return handleOauth(req, res);
  if (req.method === "GET" && req.url === "/api/settings") return send(200, { hasKey: !!readConfig().apiKey, hasVidiqKey: !!readConfig().vidiqKey, quota: quota() });
  // Any website could otherwise POST to this local API from your browser. Only OpenIQ's own page and its extension may.
  const origin = req.headers.origin;
  if (req.method === "POST" && origin && !ALLOWED_ORIGIN.test(origin)) return send(403, { error: "cross-site request blocked" });
  if (req.method === "POST" && req.url === "/api/settings") {
    let body = ""; req.on("data", c => body += c); req.on("end", () => {
      try {
        const j = JSON.parse(body || "{}"); const cfg = readConfig();
        if (typeof j.apiKey === "string") cfg.apiKey = j.apiKey.trim();
        if (typeof j.vidiqKey === "string") cfg.vidiqKey = j.vidiqKey.trim();
        if (typeof j.metaAppId === "string") cfg.metaAppId = j.metaAppId.trim();
        if (typeof j.metaAppSecret === "string") cfg.metaAppSecret = j.metaAppSecret.trim();
        writeConfig(cfg);
        send(200, { ok: true, hasKey: !!cfg.apiKey, hasVidiqKey: !!cfg.vidiqKey, quota: quota() });
      }
      catch (e) { send(400, { error: "bad json" }); }
    });
    return;
  }
  if (req.method === "GET" && req.url.startsWith("/covers/")) {
    const f = cover.servePath(req.url.split("?")[0]);
    if (!f) { res.writeHead(404); return res.end("not found"); }
    res.writeHead(200, { "Content-Type": "image/jpeg", "Cache-Control": "no-cache" });
    return fs.createReadStream(f).pipe(res);
  }
  if (req.method === "GET" && req.url === "/api/regions") {
    return send(200, ["US", "GB", "CA", "AU", "IN", "DE", "FR", "ES", "BR", "MX", "JP", "KR"]);
  }
  if (req.method === "POST" && req.url.startsWith("/api/")) {
    const name = req.url.slice(5);
    const fn = ROUTES[name];
    if (!fn) return send(404, { error: "unknown endpoint" });
    let body = ""; req.on("data", c => body += c);
    req.on("end", async () => {
      try {
        const j = JSON.parse(body || "{}");
        const out = await fn(j);
        out.quotaUsedToday = quota().units;
        send(200, out);
      } catch (e) {
        send(["no_api_key", "no_vidiq_key", "needs_reconnect"].includes(e.code) ? 428 : e.code === "bad_request" ? 400 : 500, { error: e.message, code: e.code || "error" });
      }
    });
    return;
  }
  // static
  let p = req.url.split("?")[0]; if (p === "/") p = "/index.html";
  const file = path.join(PUB, path.normalize(p).replace(/^(\.\.[/\\])+/, ""));
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); res.end("not found"); return; }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
    res.end(buf);
  });
});

server.listen(PORT, "127.0.0.1", () => console.log(`OpenIQ running at http://127.0.0.1:${PORT} — data in ${DATA}`));
