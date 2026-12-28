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
  return { title: t, score: checks.reduce((s, c) => s + (c.pass ? c.weight : 0), 0), checks };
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

function createWriter({ ai, suggest }) {
  /** {titles:[{title, score, checks}], source} — best first. */
  async function titles({ topic, keyword, notes = "" }) {
    const t = String(topic || "").trim();
    if (!t) throw Object.assign(new Error("topic required"), { code: "bad_request" });
    let list, source = "patterns";
    try {
      const text = await ai.chat("You write YouTube titles that get clicks without lying. Answer with 10 titles, one per line, nothing else.",
        `Video topic: ${t}\nFocus keyword: ${keyword || t}\n${notes ? "Notes: " + notes + "\n" : ""}Keep each under 60 characters and put the keyword early. Prefer a concrete payoff taken from the notes (money made, how it was done, first-person \"How I…\") over generic words like guide or tips. Use only facts from the topic and notes.`);
      list = listLines(text).slice(0, 12);
      if (list.length >= 3) source = "Claude"; else list = null;
    } catch { list = null; }
    if (!list) list = templateTitles(keyword || t);
    const scored = [...new Set(list)].map(x => scoreTitle(x, keyword || t)).sort((a, b) => b.score - a.score);
    return { titles: scored, source };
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

module.exports = { createWriter, scoreTitle, templateTitles };
