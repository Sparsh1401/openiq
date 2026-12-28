"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { alertFor, parseFeed } = require("../compete");
const { bestUploadTimes, viewsByWeekday, ctrFromReachCsv, toObjects } = require("../analytics");
const { scoreTitle, templateTitles, vidiqEstimate, learnStyles, rankTitles, createWriter } = require("../writer");
const { listLines } = require("../ai");
const { analyzeComments, classify } = require("../comments");
const { scoreThumb } = require("../thumbscore");
const { rankIdeas, overlap } = require("../ideas");

const NOW = Date.parse("2026-12-13T12:00:00Z");
const hoursAgo = (h) => new Date(NOW - h * 3.6e6).toISOString();

test("alertFor: 2x the median is an outlier", () => {
  assert.deepEqual(alertFor({ views: 2000, publishedAt: hoursAgo(100) }, 1000, NOW), { reason: "outlier", multiple: 2 });
});
test("alertFor: median reached within 48 h is a fast start", () => {
  assert.equal(alertFor({ views: 1200, publishedAt: hoursAgo(20) }, 1000, NOW).reason, "fast start");
});
test("alertFor: ordinary, old, or no-median videos raise nothing", () => {
  assert.equal(alertFor({ views: 1200, publishedAt: hoursAgo(100) }, 1000, NOW), null);
  assert.equal(alertFor({ views: 9000, publishedAt: hoursAgo(15 * 24) }, 1000, NOW), null);
  assert.equal(alertFor({ views: 9000, publishedAt: hoursAgo(5) }, 0, NOW), null);
});

test("parseFeed reads ids, titles and dates and decodes entities", () => {
  const xml = `<feed><title>Ch</title><entry><yt:videoId>abcdefghijk</yt:videoId><title>Tips &amp; Tricks</title><published>2026-12-12T10:00:00+00:00</published></entry>
    <entry><yt:videoId>ABCDEFGHIJK</yt:videoId><title>Two</title><published>2026-12-11T10:00:00+00:00</published></entry></feed>`;
  assert.deepEqual(parseFeed(xml).map(v => [v.videoId, v.title]), [["abcdefghijk", "Tips & Tricks"], ["ABCDEFGHIJK", "Two"]]);
});

test("bestUploadTimes groups by weekday and 3-hour slot in the time zone", () => {
  // 2026-12-07 is a Monday. 13:30 UTC = 19:00 IST.
  const vids = [
    { publishedAt: "2026-12-07T13:30:00Z", views: 3000 }, { publishedAt: "2026-11-30T13:30:00Z", views: 2800 },
    { publishedAt: "2026-12-09T02:00:00Z", views: 500 }, { publishedAt: "2026-12-02T02:00:00Z", views: 600 },
    { publishedAt: "2026-12-05T08:00:00Z", views: 1000 },
  ];
  const r = bestUploadTimes(vids, "Asia/Kolkata");
  assert.equal(r.best.day.label, "Mon");
  assert.equal(r.best.slot.label, "18:00–21:00");
  assert.equal(r.byDay.find(d => d.label === "Mon").uploads, 2);
});
test("bestUploadTimes needs 2 uploads in a slot to recommend it", () => {
  const r = bestUploadTimes([{ publishedAt: "2026-12-07T13:30:00Z", views: 9000 }, { publishedAt: "2026-12-08T02:00:00Z", views: 100 }], "UTC");
  assert.equal(r.best.slot, null);
});

test("viewsByWeekday averages daily rows", () => {
  const r = viewsByWeekday([{ day: "2026-12-07", views: 10 }, { day: "2026-11-30", views: 30 }, { day: "2026-12-08", views: 5 }]);
  assert.equal(r.find(d => d.label === "Mon").avgViews, 20);
  assert.equal(r.find(d => d.label === "Sun").avgViews, null);
});

test("ctrFromReachCsv weights CTR by impressions", () => {
  const csv = "date,channel_id,video_id,live_or_on_demand,subscribed_status,country_code,video_thumbnail_impressions,video_thumbnail_impressions_ctr\n"
    + "20261201,UC1,vidA,on_demand,subscribed,IN,100,0.10\n20261201,UC1,vidA,on_demand,not_subscribed,US,300,0.02\n20261201,UC1,vidB,on_demand,subscribed,IN,50,0.04";
  const r = Object.fromEntries(ctrFromReachCsv(csv).map(v => [v.videoId, v]));
  assert.equal(r.vidA.impressions, 400);
  assert.ok(Math.abs(r.vidA.ctr - 0.04) < 1e-9);
  assert.ok(Math.abs(r.vidB.ctr - 0.04) < 1e-9);
});

test("toObjects maps columns to names", () => {
  assert.deepEqual(toObjects({ columnHeaders: [{ name: "day" }, { name: "views" }], rows: [["2026-12-01", 5]] }), [{ day: "2026-12-01", views: 5 }]);
});

test("scoreTitle rewards keyword up front, hook word, number and mobile length", () => {
  const good = scoreTitle("GTA 6 Bank Heist: 5 Secrets Nobody Tells You", "gta 6 bank heist");
  const bad = scoreTitle("I PLAYED THIS GAME TODAY!!!", "gta 6 bank heist");
  assert.equal(good.score, 100);
  assert.ok(bad.score < 40, String(bad.score));
});
test("scoreTitle matches keyword words in any order and word form", () => {
  const s = scoreTitle("The easiest way to rob Fleeca Bank in GTA 6", "GTA 6 bank robbery");
  assert.ok(s.checks.find(c => c.label === "Keyword in the title").pass);
  assert.ok(scoreTitle("How I Robbed Fleeca Bank in GTA 6", "GTA 6 bank robbery").checks.find(c => c.label === "Keyword in the title").pass);
  assert.ok(!scoreTitle("Fleeca heist in Vice City", "GTA 6 bank robbery").checks.find(c => c.label === "Keyword in the title").pass);
});
test("scoreTitle counts easiest / without getting caught as hooks and ignores #hashtags", () => {
  const hook = (t) => scoreTitle(t, "").checks.find(c => c.label.startsWith("Has a hook")).pass;
  assert.ok(hook("The easiest way to rob Fleeca Bank in GTA 6"));
  assert.ok(hook("How I Robbed a Bank Without Getting Caught"));
  const tagged = scoreTitle("I made $68,000 in one GTA 6 bank run #gta6 #gtavi #shorts", "");
  assert.equal(tagged.title, "I made $68,000 in one GTA 6 bank run");
});
test("templateTitles fills the topic", () => {
  assert.ok(templateTitles("air fryer").every(t => t.includes("Air Fryer")));
});
test("listLines strips numbering, bullets and preamble", () => {
  assert.deepEqual(listLines('Here are 3 titles:\n1. One title\n- "Two"\n• Three'), ["One title", "Two", "Three"]);
});

test("classify: requests beat questions, then complaints, praise", () => {
  assert.equal(classify("can you do a part 2?"), "request");
  assert.equal(classify("how did you get that car?"), "question");
  assert.equal(classify("this is so boring"), "complaint");
  assert.equal(classify("best video 🔥"), "praise");
  assert.equal(classify("first"), "other");
});
test("analyzeComments counts kinds and finds repeated phrases", () => {
  const list = [
    ...Array.from({ length: 3 }, (_, i) => ({ text: "please make a bank heist guide", likes: i, author: "a" })),
    { text: "where is this location?", likes: 10, author: "b" }, { text: "love it", likes: 1, author: "c" },
  ];
  const r = analyzeComments(list);
  assert.equal(r.counts.request, 3);
  assert.equal(r.counts.question, 1);
  assert.equal(r.mostLiked[0].likes, 10);
  assert.ok(r.phrases.some(([p]) => p === "bank heist"));
});

test("scoreThumb grades a clean text thumbnail above a dark busy one", () => {
  const clean = scoreThumb({ contrast: 0.27, brightness: 0.32, saturation: 0.33, edgeDensity: 0.21, textBlocks: 3, text: ["GTA 6", "BULLETPROOF"], words: 4, maxTextHeight: 0.15, faces: 1, largestFace: 0.05 });
  const dark = scoreThumb({ contrast: 0.07, brightness: 0.12, saturation: 0.2, edgeDensity: 0.4, textBlocks: 0, text: [], words: 0, maxTextHeight: 0, faces: 0, largestFace: 0 });
  assert.equal(clean.score, 100);
  assert.equal(dark.score, 0);
  assert.equal(dark.grade, "red");
});

test("rankIdeas drops near-duplicates and caps each kind", () => {
  const c = [
    { kind: "short", title: "GTA 6 bank heist secret", score: 90 }, { kind: "short", title: "bank heist secret in GTA 6!", score: 80 },
    ...Array.from({ length: 6 }, (_, i) => ({ kind: "search", title: "keyword " + "abcdef"[i].repeat(4), score: 50 - i })),
  ];
  const r = rankIdeas(c, 12);
  assert.equal(r.filter(x => x.kind === "short").length, 1);
  assert.equal(r.filter(x => x.kind === "search").length, 4);
  assert.ok(overlap("a bank heist", "bank heist now") >= 0.6);
});

test("vidiqEstimate rewards the patterns vidIQ likes and leaves the checklist score alone", () => {
  const good = vidiqEstimate("Don't Get Caught: The Ultimate Walker Farm Stealth Guide (GTA 6)");
  const weak = vidiqEstimate("Robbing Fleeca Bank for $68,850 #gta6");
  assert.ok(good.score > weak.score);
  assert.ok(weak.matched.some(m => m.label === "dollar amount"));
  assert.equal(vidiqEstimate("x".repeat(500)).score <= 100, true);
  assert.equal(scoreTitle("GTA 6 Secret Lab", "gta 6").vidiqEstimate.score, vidiqEstimate("GTA 6 Secret Lab").score);
});

const styleRows = (word, views, n) => Array.from({ length: n }, (_, i) => ({ channelId: "c" + (i % 2), title: `${word} place ${i}`, views }));
test("learnStyles measures a style against its own channel and ignores thin samples", () => {
  const s = learnStyles([...styleRows("Plain", 100, 60), ...styleRows("Secret", 400, 30), ...styleRows("Free", 9000, 4)]);
  assert.ok(s.find(x => x.id === "secret").lift > 1.3);
  assert.ok(s.find(x => x.id === "secret").lift < 4, "pulled towards 1");
  assert.equal(s.find(x => x.id === "free").lift, 1);
  assert.ok(learnStyles([]).every(x => x.lift === 1));
});
test("rankTitles puts a proven style first and shows different styles before repeats", () => {
  const r = rankTitles(["GTA 6 Boathouse Run at Night Again", "The Secret Room in GTA 6 Boathouse", "A Hidden Safe in the GTA 6 Boathouse", "Why Is the GTA 6 Boathouse Empty?"], "gta 6", [{ id: "secret", lift: 2 }]);
  assert.equal(r[0].style, "secret");
  assert.equal(new Set(r.slice(0, 3).map(x => x.style)).size, 3);
});
test("titles still work without AI and without saved videos", async () => {
  const w = createWriter({ ai: { chat: async () => { throw new Error("off"); } }, suggest: async () => [] });
  const d = await w.titles({ topic: "GTA 6 heist" });
  assert.equal(d.source, "patterns"); assert.ok(d.titles.length > 5 && d.titles[0].style);
});
