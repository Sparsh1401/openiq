"use strict";
/**
 * Competitor watchlist: tracked channels are checked through their public RSS feed (0 quota) every hour.
 * New uploads get their stats with one videos.list call per 50 videos (1 unit), and every recent upload
 * is compared with its channel's median views. A video that clearly beats its channel becomes an alert.
 */

const FEED = "https://www.youtube.com/feeds/videos.xml?channel_id=";
const ALERT_WINDOW_DAYS = 14;   // only recent uploads can raise an alert
const OUTLIER_MULTIPLE = 2;     // views at least 2x the channel median
const FAST_START_HOURS = 48;    // or the channel's median reached within 2 days
const MIN_VIDEOS_FOR_MEDIAN = 5;

/** Pure rule: why this video is worth an alert, or null. median = the channel's median views. */
function alertFor({ views, publishedAt }, median, nowMs = Date.now()) {
  if (!(median > 0) || !publishedAt) return null;
  const hours = (nowMs - new Date(publishedAt).getTime()) / 3.6e6;
  if (hours < 0 || hours > ALERT_WINDOW_DAYS * 24) return null;
  const multiple = views / median;
  if (multiple >= OUTLIER_MULTIPLE) return { reason: "outlier", multiple };
  if (hours <= FAST_START_HOURS && multiple >= 1) return { reason: "fast start", multiple };
  return null;
}

/** Pure: [{videoId, title, publishedAt}] from a channel's RSS feed XML. */
function parseFeed(xml) {
  const entries = String(xml).split("<entry>").slice(1);
  return entries.map(e => ({
    videoId: (e.match(/<yt:videoId>([\w-]{11})<\/yt:videoId>/) || [])[1],
    title: decode((e.match(/<title>([^<]*)<\/title>/) || [])[1] || ""),
    publishedAt: (e.match(/<published>([^<]+)<\/published>/) || [])[1] || null,
  })).filter(v => v.videoId);
}
const decode = (s) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");

function createCompete({ yt, store, median, iso8601ToSec }) {
  const channels = () => store.tracked().filter(t => t.kind === "channel");

  async function fetchNew(channelId) {
    const res = await fetch(FEED + channelId);
    if (!res.ok) throw new Error(`feed ${res.status}`);
    const fresh = parseFeed(await res.text()).filter(v => !store.knownVideo(v.videoId));
    for (let i = 0; i < fresh.length; i += 50) {
      const batch = fresh.slice(i, i + 50);
      const v = await yt("videos", { part: "snippet,statistics,contentDetails", id: batch.map(b => b.videoId).join(",") }, "videos");
      store.recordVideos(v.items.map(item => ({
        videoId: item.id, channelId, title: item.snippet.title, publishedAt: item.snippet.publishedAt,
        views: Number(item.statistics.viewCount) || 0, likes: Number(item.statistics.likeCount) || 0,
        comments: Number(item.statistics.commentCount) || 0,
      })));
    }
    return fresh.length;
  }

  /** Compare each recent upload of one channel with that channel's median and store the alerts. */
  function evaluate(channelId) {
    const vids = store.channelVideos(channelId, 50);
    const med = median(vids.map(v => v.views));
    if (vids.length < MIN_VIDEOS_FOR_MEDIAN) return { channelId, median: med, videos: vids.length, alerts: 0 };
    const title = store.channelTitle(channelId);
    let n = 0;
    for (const v of vids) {
      const a = alertFor({ views: v.views, publishedAt: v.published_at }, med);
      if (!a) continue;
      store.upsertAlert({ videoId: v.video_id, channelId, channelTitle: title, title: v.title, publishedAt: v.published_at,
        views: v.views, multiple: a.multiple, reason: a.reason });
      n++;
    }
    return { channelId, median: med, videos: vids.length, alerts: n };
  }

  /** Hourly job and "Check now": feeds first, then alerts for every tracked channel. */
  async function check() {
    const results = [];
    for (const c of channels()) {
      try { const added = await fetchNew(c.ref); results.push({ ...evaluate(c.ref), title: c.title, added, ok: true }); }
      catch (e) { results.push({ channelId: c.ref, title: c.title, ok: false, error: e.message }); }
    }
    return results;
  }

  /** Watchlist view: each channel with its median and latest upload, plus alerts newest first. */
  function overview() {
    const list = channels().map(c => {
      const vids = store.channelVideos(c.ref, 50);
      const latest = vids[0] || null;
      return { channelId: c.ref, title: c.title || store.channelTitle(c.ref), median: median(vids.map(v => v.views)), videos: vids.length,
        latest: latest && { videoId: latest.video_id, title: latest.title, publishedAt: latest.published_at, views: latest.views } };
    });
    const alerts = store.alerts(ALERT_WINDOW_DAYS);
    return { channels: list, alerts, unseen: alerts.filter(a => !a.seen).length,
      rule: `Alert when an upload from the last ${ALERT_WINDOW_DAYS} days has ${OUTLIER_MULTIPLE}× its channel's median views, or reaches the median within ${FAST_START_HOURS} h.` };
  }

  return { check, evaluate, overview };
}

module.exports = { createCompete, alertFor, parseFeed };
