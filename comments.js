"use strict";
/**
 * Comment insights for any video: questions, requests (video ideas), praise and complaints,
 * the phrases people repeat and the most-liked comments. commentThreads.list costs 1 unit per 100.
 */

const KINDS = [
  ["request", /\b(make|do|next|part\s*\d|pls|please|can you|could you|you should|video on|tutorial|cover|try)\b/i],
  ["question", /\?|^(how|what|why|where|when|which|who|is|are|does|do|can|did)\b/i],
  ["complaint", /\b(hate|boring|clickbait|worst|bad|dislike|fake|too long|lag|unsubscrib|cringe|waste)\b/i],
  ["praise", /\b(love|best|great|amazing|awesome|fire|goat|legend|insane|perfect|thanks|thank you)\b|🔥|❤|😍|👏/iu],
];
const STOP = new Set("the a an and or but to of in on for with is are was were be it this that i you he she they we my your his her its our their me him them so just at as by from not no yes do did does have has had what how why when where who which can could would should will im its dont cant like get got one all out up about more than then there here very really too also if".split(" "));

/** Pure: first matching kind or "other". Requests win over questions ("can you do a part 2?"). */
const classify = (text) => (KINDS.find(([, re]) => re.test(text)) || ["other"])[0];

/** Pure: [{text, likes, author}] → counts per kind, examples, repeated phrases, most liked. */
function analyzeComments(list) {
  const rows = list.map(c => ({ ...c, kind: classify(c.text) }));
  const counts = Object.fromEntries(["request", "question", "praise", "complaint", "other"].map(k => [k, rows.filter(r => r.kind === k).length]));
  const examples = Object.fromEntries(Object.keys(counts).map(k => [k, rows.filter(r => r.kind === k).sort((a, b) => b.likes - a.likes).slice(0, 6)]));
  const phrases = new Map();
  for (const r of rows) {
    const w = r.text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(x => x.length > 2 && !STOP.has(x));
    const seen = new Set();
    for (let i = 0; i + 1 < w.length; i++) seen.add(w[i] + " " + w[i + 1]);
    for (const x of w) seen.add(x);
    for (const p of seen) phrases.set(p, (phrases.get(p) || 0) + 1);
  }
  const top = [...phrases].filter(([p, n]) => n >= 3 && (p.includes(" ") || n >= 5)).sort((a, b) => b[1] - a[1] || b[0].length - a[0].length).slice(0, 15);
  return { total: rows.length, counts, examples, phrases: top, mostLiked: [...rows].sort((a, b) => b.likes - a.likes).slice(0, 8) };
}

function createComments({ yt, ai }) {
  async function fetchAll(videoId, max) {
    const out = [];
    let page = null;
    while (out.length < max) {
      const j = await yt("commentThreads", { part: "snippet", videoId, maxResults: 100, order: "relevance", textFormat: "plainText", ...(page ? { pageToken: page } : {}) }, "commentThreads");
      out.push(...j.items.map(i => { const s = i.snippet.topLevelComment.snippet;
        return { text: s.textDisplay, likes: s.likeCount || 0, author: s.authorDisplayName, replies: i.snippet.totalReplyCount || 0 }; }));
      page = j.nextPageToken;
      if (!page) break;
    }
    return out.slice(0, max);
  }

  /** Insights for one video; adds a short AI summary of requests and questions when a local model runs. */
  async function insights({ videoId, max = 300 }) {
    const list = await fetchAll(videoId, Math.min(Number(max) || 300, 1000));
    const out = analyzeComments(list);
    let summary = null;
    const asks = [...out.examples.request, ...out.examples.question].map(c => "- " + c.text.slice(0, 200)).join("\n");
    if (asks) {
      summary = await ai.chat("Summarise what these viewers ask for, for a channel owner choosing the next video. One short bullet per distinct ask, merging repeats, most common first. Plain text.", asks, { temperature: 0.3 }).catch(() => null);
    }
    return { videoId, ...out, summary };
  }

  return { insights };
}

module.exports = { createComments, analyzeComments, classify };
