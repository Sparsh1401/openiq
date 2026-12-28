"use strict";
/**
 * My channel: your own YouTube Analytics (read-only scope, no earnings), the best time to post,
 * and CTR from YouTube's Reporting API (the Analytics API does not return impressions or CTR).
 */

const REPORTS = "https://youtubeanalytics.googleapis.com/v2/reports";
const REPORTING = "https://youtubereporting.googleapis.com/v1";
const REACH_REPORT = "channel_reach_basic_a1";
const DAYS = 28;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const SLOT_HOURS = 3;
const MIN_UPLOADS_PER_SLOT = 2;

const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const medianOf = (a) => { const s = a.filter(Number.isFinite).sort((x, y) => x - y); const m = Math.floor(s.length / 2);
  return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };

/** Pure: rows of an Analytics response as objects keyed by column name. */
function toObjects(j) {
  const cols = (j.columnHeaders || []).map(c => c.name);
  return (j.rows || []).map(r => Object.fromEntries(cols.map((c, i) => [c, r[i]])));
}

/**
 * Pure: when your uploads did best. videos: [{publishedAt, views}] with views compared to the channel median.
 * Weekday and 3-hour slot in the given IANA time zone; a slot needs MIN_UPLOADS_PER_SLOT uploads to be recommended.
 */
function bestUploadTimes(videos, timeZone) {
  const med = medianOf(videos.map(v => v.views));
  if (!med) return { byDay: [], bySlot: [], best: null };
  const fmt = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "numeric", hourCycle: "h23" });
  const parts = (iso) => Object.fromEntries(fmt.formatToParts(new Date(iso)).map(p => [p.type, p.value]));
  const rows = videos.filter(v => v.publishedAt).map(v => { const p = parts(v.publishedAt);
    return { day: p.weekday, slot: Math.floor(Number(p.hour) / SLOT_HOURS) * SLOT_HOURS, multiple: v.views / med }; });
  const group = (key, labels) => labels.map(label => {
    const list = rows.filter(r => r[key] === label);
    return { label, uploads: list.length, medianMultiple: medianOf(list.map(r => r.multiple)) };
  });
  const byDay = group("day", WEEKDAYS);
  const bySlot = group("slot", Array.from({ length: 24 / SLOT_HOURS }, (_, i) => i * SLOT_HOURS))
    .map(s => ({ ...s, label: `${String(s.label).padStart(2, "0")}:00–${String(s.label + SLOT_HOURS).padStart(2, "0")}:00` }));
  const pick = (list) => list.filter(x => x.uploads >= MIN_UPLOADS_PER_SLOT).sort((a, b) => b.medianMultiple - a.medianMultiple)[0] || null;
  return { byDay, bySlot, best: { day: pick(byDay), slot: pick(bySlot) }, timeZone, uploads: rows.length };
}

/** Pure: average views per weekday from daily rows [{day:"YYYY-MM-DD", views}]. */
function viewsByWeekday(daily) {
  return WEEKDAYS.map((label, i) => {
    const list = daily.filter(d => new Date(d.day + "T12:00:00Z").getUTCDay() === i).map(d => d.views);
    return { label, avgViews: list.length ? list.reduce((s, x) => s + x, 0) / list.length : null };
  });
}

/** Pure: per-video impressions and CTR from the reach report CSV (rows are per day, country, subscribed status). */
function ctrFromReachCsv(csv) {
  const [head, ...lines] = String(csv).trim().split("\n");
  const cols = head.split(",");
  const iv = cols.indexOf("video_id"), ii = cols.indexOf("video_thumbnail_impressions"), ic = cols.indexOf("video_thumbnail_impressions_ctr");
  const byVideo = new Map();
  for (const line of lines) {
    const f = line.split(",");
    const imp = Number(f[ii]) || 0, ctr = Number(f[ic]) || 0;
    const cur = byVideo.get(f[iv]) || { impressions: 0, clicks: 0 };
    byVideo.set(f[iv], { impressions: cur.impressions + imp, clicks: cur.clicks + imp * ctr });
  }
  return [...byVideo].map(([videoId, v]) => ({ videoId, impressions: v.impressions, ctr: v.impressions ? v.clicks / v.impressions : null }));
}

function createAnalytics({ oauth, channelUploads, yt }) {
  const fail = (msg, code) => Object.assign(new Error(msg), { code });

  async function report(params) {
    const token = await oauth.analyticsToken();
    const qs = new URLSearchParams({ ids: "channel==MINE", ...params });
    const j = await (await fetch(`${REPORTS}?${qs}`, { headers: { Authorization: "Bearer " + token } })).json();
    if (j.error) throw fail("YouTube Analytics: " + j.error.message, j.error.code === 403 ? "needs_reconnect" : "analytics_error");
    return toObjects(j);
  }

  /** 28-day audit vs the 28 days before, traffic sources, Shorts vs long, top videos, daily views. */
  async function overview({ timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone } = {}) {
    const end = Date.now() - 864e5, start = end - (DAYS - 1) * 864e5, prevEnd = start - 864e5, prevStart = prevEnd - (DAYS - 1) * 864e5;
    const range = { startDate: isoDay(start), endDate: isoDay(end) };
    const totals = "views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained,subscribersLost,likes,comments,shares";
    const [now, prev, traffic, types, daily, top] = await Promise.all([
      report({ ...range, metrics: totals }),
      report({ startDate: isoDay(prevStart), endDate: isoDay(prevEnd), metrics: totals }),
      report({ ...range, dimensions: "insightTrafficSourceType", metrics: "views,estimatedMinutesWatched", sort: "-views" }),
      report({ ...range, dimensions: "creatorContentType", metrics: "views,estimatedMinutesWatched,averageViewPercentage" }),
      report({ ...range, dimensions: "day", metrics: "views,subscribersGained", sort: "day" }),
      report({ ...range, dimensions: "video", metrics: "views,estimatedMinutesWatched,averageViewDuration,averageViewPercentage,subscribersGained", sort: "-views", maxResults: "15" }),
    ]);
    const ids = top.map(t => t.video);
    const info = ids.length ? await yt("videos", { part: "snippet", id: ids.join(",") }, "videos") : { items: [] };
    const titles = Object.fromEntries(info.items.map(i => [i.id, { title: i.snippet.title, publishedAt: i.snippet.publishedAt,
      thumbnail: (i.snippet.thumbnails.medium || i.snippet.thumbnails.default || {}).url }]));
    const ctr = await ctrByVideo().catch(() => null);
    const ctrMap = ctr && ctr.videos ? Object.fromEntries(ctr.videos.map(v => [v.videoId, v])) : {};
    return {
      range, totals: now[0] || {}, previous: prev[0] || {}, traffic, contentTypes: types, daily,
      topVideos: top.map(t => ({ ...t, ...(titles[t.video] || {}), impressions: (ctrMap[t.video] || {}).impressions ?? null, ctr: (ctrMap[t.video] || {}).ctr ?? null })),
      viewersByWeekday: viewsByWeekday(daily), ctrStatus: ctr ? ctr.status : "unavailable", timeZone,
    };
  }

  /** Best time to post from your last 100 uploads (≈4 Data API units) and when your viewers watch. */
  async function myChannelId() {
    const token = await oauth.analyticsToken();
    const j = await (await fetch("https://www.googleapis.com/youtube/v3/channels?part=id&mine=true", { headers: { Authorization: "Bearer " + token } })).json();
    const id = j.items && j.items[0] && j.items[0].id;
    if (!id) throw fail("no YouTube channel on this login", "needs_reconnect");
    return id;
  }

  async function bestTime({ timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone } = {}) {
    const { videos } = await channelUploads(await myChannelId(), 100);
    const old = videos.filter(v => Date.now() - new Date(v.publishedAt).getTime() > 7 * 864e5); // let new uploads settle first
    return { ...bestUploadTimes(old, timeZone), method: `Each upload's views compared with your median, grouped by weekday and ${SLOT_HOURS}-hour slot in ${timeZone}. Uploads younger than 7 days are left out. YouTube's API does not share the hours your viewers are online.` };
  }

  /** Audience retention curve for one of your videos, with its steepest drop. */
  async function retention({ videoId }) {
    if (!/^[\w-]{11}$/.test(String(videoId || ""))) throw fail("video id required", "bad_request");
    const rows = await report({ startDate: "2005-01-01", endDate: isoDay(Date.now()), dimensions: "elapsedVideoTimeRatio",
      metrics: "audienceWatchRatio,relativeRetentionPerformance", filters: "video==" + videoId, sort: "elapsedVideoTimeRatio" });
    let drop = null;
    for (let i = 1; i < rows.length; i++) {
      const d = rows[i - 1].audienceWatchRatio - rows[i].audienceWatchRatio;
      if (i > 2 && (!drop || d > drop.size)) drop = { at: rows[i].elapsedVideoTimeRatio, size: d };
    }
    return { videoId, curve: rows, steepestDrop: drop };
  }

  // ---------- CTR (Reporting API) ----------
  async function reporting(pathname, init = {}) {
    const token = await oauth.analyticsToken();
    const res = await fetch(REPORTING + pathname, { ...init, headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" } });
    const j = await res.json();
    if (j.error) throw fail("YouTube Reporting: " + j.error.message, "analytics_error");
    return j;
  }
  const reachJob = async () => ((await reporting("/jobs")).jobs || []).find(j => j.reportTypeId === REACH_REPORT) || null;

  /** One-time: ask YouTube to produce the daily reach report (impressions + CTR). First data arrives in about a day. */
  async function startCtrReports() {
    const job = await reachJob();
    if (job) return { started: false, job: job.id, note: "already running" };
    const created = await reporting("/jobs", { method: "POST", body: JSON.stringify({ reportTypeId: REACH_REPORT, name: "OpenIQ CTR" }) });
    return { started: true, job: created.id, note: "YouTube makes the first reports within about 24–48 hours" };
  }

  /** Impressions and CTR per video over the latest reports (up to 28 days). */
  async function ctrByVideo() {
    const job = await reachJob();
    if (!job) return { status: "not started", videos: [] };
    const reports = ((await reporting(`/jobs/${job.id}/reports`)).reports || [])
      .sort((a, b) => b.startTime.localeCompare(a.startTime)).slice(0, DAYS);
    if (!reports.length) return { status: "waiting for YouTube's first report", videos: [] };
    const token = await oauth.analyticsToken();
    const csvs = await Promise.all(reports.map(async r => (await fetch(r.downloadUrl, { headers: { Authorization: "Bearer " + token } })).text()));
    const merged = new Map();
    for (const v of csvs.flatMap(ctrFromReachCsv)) {
      const cur = merged.get(v.videoId) || { impressions: 0, clicks: 0 };
      merged.set(v.videoId, { impressions: cur.impressions + v.impressions, clicks: cur.clicks + v.impressions * (v.ctr || 0) });
    }
    return { status: `${reports.length} daily reports`, videos: [...merged].map(([videoId, v]) => ({ videoId, impressions: v.impressions, ctr: v.impressions ? v.clicks / v.impressions : null })) };
  }

  return { overview, bestTime, retention, startCtrReports, ctrByVideo };
}

module.exports = { createAnalytics, bestUploadTimes, viewsByWeekday, ctrFromReachCsv, toObjects };
