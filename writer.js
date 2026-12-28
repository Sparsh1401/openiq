"use strict";
/**
 * Write: title ideas, a description and tags for a topic. Titles come from the local AI model when one
 * runs, else from proven title patterns; every title is scored with the same visible checklist.
 */
const { listLines } = require("./ai");

const POWER = /\b(secrets?|hidden|never|nobody|best|worst|insane|crazy|eas(?:y|ier|iest)|fast(?:er|est)?|ultimate|free|new|rare|only|every|first|last|biggest|tried|truth|mistakes?|why|how|vs|perfect|without|caught|made|robbed|stole|profit|glitch)\b/i;
const STOP = new Set(["a", "an", "the", "in", "of", "to", "for", "on", "and"]);
const words = (s) => (String(s).toLowerCase().match(/[a-z0-9$]+/g) || []);
// Same word or same stem ("rob" / "robbed" / "robbery"): a shared start of at least 3 letters,
// covering all but the last 2 letters of the shorter word.
const sameWord = (a, b) => {
  let n = 0; while (n < a.length && a[n] === b[n]) n++;
  return a === b || n >= Math.max(3, Math.min(a.length, b.length) - 2);
};
/** Pure: where the keyword's words sit in the title (any order, any word form): first char index, or -1 if any is missing. */
function keywordAt(title, keyword) {
  const lower = title.toLowerCase(), tw = [...lower.matchAll(/[a-z0-9$]+/g)];
  const need = words(keyword).filter(w => !STOP.has(w));
  const hits = need.map(k => tw.find(m => sameWord(m[0], k)));
  return hits.length && hits.every(Boolean) ? Math.min(...hits.map(m => m.index)) : -1;
}
const MOBILE_CUTOFF = 60;

// Patterns learned from 152 titles vidIQ scored (2026-12). Points are how much each one moved vidIQ's score.
// On titles left out of the fit the ranking matched vidIQ only loosely (0.41 of 1): a hint, not a click forecast.
const VIDIQ_BASE = 91.1, VIDIQ_PER_CHAR = 0.026, VIDIQ_SHORT = -1.2;
const VIDIQ_PATTERNS = [
  ["warning (don't, never, mistake)", 2.3, /\b(don'?t|never|stop|mistake|before it'?s)\b/i],
  ["strong claim (easiest, ultimate, perfect)", 2.0, /\b(easiest|ultimate|perfect|cleanest|most|right way|best|biggest|insane)\b/i],
  ["secret or hidden", 1.8, /\b(secret|hidden|nobody|truth|missing|unlock)\b/i],
  ["story (... or so I)", 1.3, /\.\.\.|…|\bso i\b/i],
  ["starts with I / how I", 0.7, /^\W*(i|my|we|how i)\b/i],
  ["how to", 0.6, /\bhow to\b/i],
  ["brackets", 0.6, /\(/],
  ["emoji", -1.0, /[\u{1F300}-\u{1FAFF}]/u],
  ["guide / walkthrough / tips", -1.1, /\b(guide|walkthrough|explained|tips|method)\b/i],
  ["free", -1.2, /\bfree\b/i],
  ["robbery / heist / raid", -1.4, /\b(robbery|robbing|heist|raid)\b/i],
  ["no alarms / without", -1.5, /\b(no alarms?|zero alarms?|without|undetected|no tracker|unseen)\b/i],
  ["dollar amount", -2.6, /\$\s?\d/],
];
/** Pure: rough guess of vidIQ's title score, with the patterns that moved it. */
function vidiqEstimate(title) {
  const t = String(title || "").replace(/(\s+#\w+)+\s*$/, "").trim();
  const matched = VIDIQ_PATTERNS.filter(([, , re]) => re.test(t)).map(([label, points]) => ({ label, points }));
  const raw = VIDIQ_BASE + Math.min(t.length, 100) * VIDIQ_PER_CHAR + (t.length < 45 ? VIDIQ_SHORT : 0) + matched.reduce((s, m) => s + m.points, 0);
  return { score: Math.round(Math.max(0, Math.min(100, raw))), matched };
}

/** Pure: transparent title score out of 100 with per-check detail. */
function scoreTitle(title, keyword = "") {
  // Shorts titles carry #hashtags at the end; they are not part of what a viewer reads as the title.
  const t = String(title || "").replace(/(\s+#\w+)+\s*$/, "").trim(), kw = String(keyword || "").toLowerCase().trim();
  const at = kw ? keywordAt(t, kw) : -1;
  const words = t.split(/\s+/).filter(Boolean);
  const capsWords = words.filter(w => w.length > 2 && w === w.toUpperCase() && /[A-Z]/.test(w)).length;
  const checks = [
    { label: `Fits on mobile (30–${MOBILE_CUTOFF} characters)`, pass: t.length >= 30 && t.length <= MOBILE_CUTOFF, weight: 20, detail: `${t.length} chars` },
    { label: "Keyword in the title", pass: !kw || at >= 0, weight: 20, detail: kw ? (at >= 0 ? "present" : "missing") : "no keyword given" },
    { label: "Keyword in the first half", pass: !kw || (at >= 0 && at <= t.length / 2), weight: 10, detail: kw && at >= 0 ? `starts at character ${at + 1}` : "—" },
    { label: "Has a hook word (secret, never, best, why, vs…)", pass: POWER.test(t), weight: 15, detail: (t.match(POWER) || ["none"])[0] },
    { label: "Has a number", pass: /\d/.test(t), weight: 10, detail: (t.match(/\d[\d,.]*/) || ["none"])[0] },
    { label: "At most 2 words in capitals", pass: capsWords <= 2, weight: 10, detail: `${capsWords} in capitals` },
    { label: "No !!! or ??? spam", pass: !/[!?]{2,}/.test(t), weight: 5, detail: /[!?]{2,}/.test(t) ? "repeated punctuation" : "clean" },
    { label: "4–12 words", pass: words.length >= 4 && words.length <= 12, weight: 10, detail: `${words.length} words` },
  ];
  return { title: t, score: checks.reduce((s, c) => s + (c.pass ? c.weight : 0), 0), checks, vidiqEstimate: vidiqEstimate(t) };
}

const TEMPLATES = [
  "I Tried {K} So You Don't Have To", "{K}: 7 Things Nobody Tells You", "The {K} Secret Nobody Talks About",
  "{K} in 60 Seconds", "Stop Doing {K} Wrong (Do This Instead)", "Why Everyone Is Wrong About {K}",
  "{K} vs What Everyone Expects", "Beginner vs Pro: {K}", "The Easiest Way to Master {K}", "5 {K} Mistakes You Keep Making",
  "I Did {K} for 7 Days — Here's What Happened", "Best {K} Tips for 2027",
];
// Typed with capitals ("GTA 6 heist") stays as typed; all lower case gets title case.
const titleCase = (s) => /[A-Z]/.test(s) ? s : s.replace(/\b\w/g, c => c.toUpperCase());
/** Pure: pattern titles for a topic. */
const templateTitles = (topic) => TEMPLATES.map(p => p.replace("{K}", titleCase(String(topic).trim())));

// Title styles and how to ask for each. OpenIQ measures how much each style beats its own channel's usual views.
const STYLES = [
  { id: "secret", ask: "something hidden or that most people miss", re: /\b(secrets?|hidden|nobody|no one|didn'?t know|missed?|easter egg)\b/i },
  { id: "strong claim", ask: "a strong claim that is true, such as easiest, best or fastest", re: /\b(best|worst|biggest|fastest|easiest|craziest|most|ultimate|perfect|insane)\b/i },
  { id: "money", ask: "the exact amount of money made, only if the notes give one", re: /\$\s?\d|\bmillion\b/i },
  { id: "free", ask: "something free the viewer can get, only if the notes say so", re: /\bfree\b/i },
  { id: "story", ask: "a first-person story with a turn, such as I did X and Y happened", re: /\.\.\.|…|^\W*(i|we)\s+(\w+ed|found|stole|made|spent|got|became|went)\b/i },
  { id: "how to", ask: "how to do the one thing the viewer wants", re: /\b(how to|how you|(easiest|best) way)\b/i },
  { id: "question", ask: "a question the video answers", re: /\?|^\W*(what|why|can|is|does|do|who)\b/i },
  { id: "warning", ask: "a mistake to avoid", re: /\b(don'?t|never|stop|before you|mistakes?|wrong|avoid)\b/i },
];
const MIN_CHANNEL_VIDEOS = 8, MIN_STYLE_VIDEOS = 12, SHRINK = 60;
const mean = (a) => a.reduce((s, x) => s + x, 0) / a.length;
const middle = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

/**
 * Pure: how each title style did against its own channel's median views. rows: {channelId, title, views}.
 * lift 1.4 = about 40% more views than the channel's other titles. Small samples are pulled towards 1.
 */
function learnStyles(rows) {
  const channels = Map.groupBy(rows.filter(r => r.title && r.views >= 0), r => r.channelId);
  const videos = [...channels.values()].filter(v => v.length >= MIN_CHANNEL_VIDEOS).flatMap(v => {
    const usual = middle(v.map(x => x.views));
    return usual >= 20 ? v.map(x => ({ title: x.title, gain: Math.log2((x.views + 1) / usual) })) : [];
  });
  return STYLES.map(({ id, re }) => {
    const used = videos.filter(v => re.test(v.title)), rest = videos.filter(v => !re.test(v.title));
    if (used.length < MIN_STYLE_VIDEOS || !rest.length) return { id, videos: used.length, lift: 1 };
    const gain = mean(used.map(v => v.gain)) - mean(rest.map(v => v.gain));
    return { id, videos: used.length, lift: Math.round(100 * 2 ** (gain * used.length / (used.length + SHRINK))) / 100 };
  });
}

/** Pure: titles best first by learned style, one per style before any repeats; format problems push a title down. */
function rankTitles(titles, keyword, styles) {
  const liftOf = new Map(styles.map(s => [s.id, s.lift]));
  const scored = titles.map(title => {
    const card = scoreTitle(title, keyword);
    const found = STYLES.filter(s => s.re.test(card.title)).map(s => ({ id: s.id, lift: liftOf.get(s.id) ?? 1 })).sort((a, b) => b.lift - a.lift);
    const gain = found.reduce((s, f) => s + Math.log2(f.lift), 0);
    return { ...card, title, style: found[0]?.id || "plain", styles: found, rank: gain - (100 - card.score) / 100 };
  }).sort((a, b) => b.rank - a.rank);
  const firsts = scored.filter((x, i) => scored.findIndex(y => y.style === x.style) === i);
  return [...firsts, ...scored.filter(x => !firsts.includes(x))];
}

function createWriter({ ai, suggest, videoTitles = () => [] }) {
  /** {titles:[{title, score, checks, style}], styles, source} — best first. */
  async function titles({ topic, keyword, notes = "" }) {
    const t = String(topic || "").trim();
    if (!t) throw Object.assign(new Error("topic required"), { code: "bad_request" });
    const styles = learnStyles(videoTitles());
    const byLift = [...styles].sort((a, b) => b.lift - a.lift);
    let list, source = "patterns";
    try {
      const text = await ai.chat("You write YouTube titles that get clicks without lying. Answer with 12 titles, one per line, nothing else: no labels, no numbering.",
        `Video topic: ${t}\nFocus keyword: ${keyword || t}\n${notes ? "Notes: " + notes + "\n" : ""}Write original titles in these different styles, best performing first; write two for each of the first four and skip a style the facts do not support:\n${byLift.map(s => "- " + STYLES.find(x => x.id === s.id).ask).join("\n")}\nEach title needs its own idea, not the same sentence reworded. Keep each under 60 characters and include the keyword where it reads naturally. Prefer a concrete payoff taken from the notes (money made, how it was done, first-person \"How I…\") over generic words like guide or tips. Use only facts from the topic and notes.`);
      list = listLines(text).slice(0, 14);
      if (list.length >= 3) source = "Claude"; else list = null;
    } catch { list = null; }
    if (!list) list = templateTitles(keyword || t);
    return { titles: rankTitles([...new Set(list)], keyword || t, styles), styles: byLift, source };
  }

  /** Tags from YouTube autocomplete for the keyword (free, no quota). */
  async function tags({ keyword }) {
    const k = String(keyword || "").trim();
    if (!k) return [];
    const [a, b] = await Promise.all([suggest(k), suggest(k + " ")]);
    const seen = new Set();
    return [k, ...a, ...b].map(x => x.toLowerCase()).filter(x => !seen.has(x) && seen.add(x)).slice(0, 15);
  }

  /** Description: AI when available, else a template with the keyword in the opening line. */
  async function description({ title, keyword, notes = "" }) {
    const k = String(keyword || title || "").trim();
    const tagList = await tags({ keyword: k }).catch(() => []);
    const hashtags = tagList.slice(0, 3).map(x => "#" + x.replace(/[^\p{L}\p{N}]/gu, "")).join(" ");
    try {
      const text = await ai.chat("You write YouTube descriptions. Plain text, no markdown. First sentence contains the keyword. Viewers see only the first lines before they expand it, so open with what happens in the video, then add the detail that helps someone decide to watch. Use only what the title and notes say. Add a 'Chapters' block with 00:00 placeholders.",
        `Title: ${title}\nKeyword: ${k}\n${notes ? "What happens in the video: " + notes : ""}`);
      return { description: text + (hashtags ? "\n\n" + hashtags : ""), tags: tagList, source: "Claude" };
    } catch {
      const opening = title.toLowerCase().includes(k.toLowerCase()) ? title : `${titleCase(k)}: ${title}`;
      const text = `${opening}.\n\n${notes || "In this video: what happens, why it matters and how you can do it yourself."}\n\nChapters\n00:00 Intro\n00:00 \n00:00 \n\nIf this helped, subscribe for more ${k} videos.${hashtags ? "\n\n" + hashtags : ""}`;
      return { description: text, tags: tagList, source: "template" };
    }
  }

  return { titles, tags, description };
}

module.exports = { createWriter, scoreTitle, vidiqEstimate, templateTitles, learnStyles, rankTitles };
