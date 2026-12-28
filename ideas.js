"use strict";
/**
 * Daily ideas: one ranked list from what OpenIQ already collected, costing no quota:
 * competitor uploads beating their channel, Shorts that work on your saved Radar terms,
 * and keywords with demand but little competition. Each idea says why it is on the list.
 */

const MAX_PER_KIND = 4;
const SAME_IDEA = 0.6; // word overlap above which two ideas count as one
const MIN_DEMAND = 40, MAX_COMPETITION = 70; // a keyword is an idea only with real demand and beatable competition

const words = (s) => new Set(String(s || "").toLowerCase().replace(/#\S+/g, "").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(w => w.length > 2));
function overlap(a, b) {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return 0;
  let n = 0; for (const w of A) if (B.has(w)) n++;
  return n / Math.min(A.size, B.size);
}

/** Pure: candidates [{kind, title, why, score, url}] → best `limit`, near-duplicates and kind overflow dropped. */
function rankIdeas(candidates, limit = 12) {
  const out = [], perKind = {};
  for (const c of [...candidates].sort((a, b) => b.score - a.score)) {
    if ((perKind[c.kind] || 0) >= MAX_PER_KIND) continue;
    if (out.some(o => overlap(o.title, c.title) >= SAME_IDEA)) continue;
    out.push(c); perKind[c.kind] = (perKind[c.kind] || 0) + 1;
    if (out.length >= limit) break;
  }
  return out;
}

const clamp = (x) => Math.max(0, Math.min(100, Math.round(x)));

function createIdeas({ store, radar }) {
  function candidates() {
    const fromAlerts = store.alerts(7).map(a => ({
      kind: "competitor", title: a.title, url: `https://www.youtube.com/watch?v=${a.video_id}`,
      why: `${a.channel_title || "A tracked channel"}: ${a.multiple.toFixed(1)}× their usual views (${a.reason}). Make your own take.`,
      score: clamp(45 + Math.log2(Math.max(a.multiple, 1)) * 18),
    }));
    const seeds = store.sfQueries();
    const fromRadar = radar.ranked({ platform: null, sinceDays: 14, limit: 200, seeds }).filter(p => p.score != null).slice(0, 30).map(p => ({
      kind: "short", title: (p.caption || "").replace(/#\S+/g, "").trim().slice(0, 100), url: p.url,
      why: `Short working now: score ${p.score}${p.breakout ? `, ${p.breakout.toFixed(1)}× ${p.creator || "the creator"}'s usual` : ""}.`,
      score: clamp(p.score),
    })).filter(c => c.title);
    const fromKeywords = store.keywordScores(30).filter(k => k.demand >= MIN_DEMAND && k.competition <= MAX_COMPETITION).map(k => ({
      kind: "search", title: k.term, url: null,
      why: `People search it (demand ${Math.round(k.demand)}) and competition is ${Math.round(k.competition)}. A video targeting this phrase.`,
      score: clamp((k.opportunity ?? (k.demand - k.competition / 2)) * 0.9),
    }));
    return [...fromAlerts, ...fromRadar, ...fromKeywords];
  }

  function today({ limit = 12 } = {}) {
    const all = candidates();
    return { date: new Date().toLocaleDateString("en-CA"), ideas: rankIdeas(all, limit), considered: all.length,
      sources: "Competitor alerts (last 7 days), Radar Shorts on your saved terms (last 14 days), keywords you researched (last 30 days). No quota used." };
  }
  return { today };
}

module.exports = { createIdeas, rankIdeas, overlap };
