"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { parseCount, normalizeTag, parseHashtagPage } = require("../shortform");

test("parseCount reads YouTube's short numbers", () => {
  assert.equal(parseCount("13M videos"), 13000000);
  assert.equal(parseCount(" 1.9M channels"), 1900000);
  assert.equal(parseCount("2.5K videos"), 2500);
  assert.equal(parseCount("1,234 videos"), 1234);
  assert.equal(parseCount("no number"), null);
});

test("normalizeTag strips # and case, refuses spaces and symbols", () => {
  assert.equal(normalizeTag("#GTA6"), "gta6");
  assert.equal(normalizeTag("gta_vi"), "gta_vi");
  assert.equal(normalizeTag("露西亚"), "露西亚");
  assert.equal(normalizeTag("gta 6"), null);
  assert.equal(normalizeTag("../x"), null);
  assert.equal(normalizeTag(""), null);
});

test("parseHashtagPage: size line and Short ids in page order, no repeats", () => {
  const html = `x{"metadataRows":[{"metadataParts":[{"text":{"content":"13M videos • 1.9M channels"}}]}]}
    {"entityId":"shorts-shelf-item-MM0SVFbUmMA"} {"entityId":"shorts-shelf-item-abcdefghijk"} {"entityId":"shorts-shelf-item-MM0SVFbUmMA"}`;
  assert.deepEqual(parseHashtagPage(html), { videos: 13000000, channels: 1900000, ids: ["MM0SVFbUmMA", "abcdefghijk"] });
});

test("parseHashtagPage: escaped bullet and a page with no Shorts", () => {
  const html = `"metadataParts":[{"text":{"content":"2.5K videos \\u2022 800 channels"}}]`;
  assert.deepEqual(parseHashtagPage(html), { videos: 2500, channels: 800, ids: [] });
});

test("parseHashtagPage: unknown hashtag page has no size", () => {
  assert.deepEqual(parseHashtagPage("<html>nothing</html>"), { videos: null, channels: null, ids: [] });
});

const { parseIgTagSearch, parseIgTagInfo } = require("../shortform");

test("parseIgTagSearch: results[] or tags[], name + media_count, bad rows dropped", () => {
  assert.deepEqual(parseIgTagSearch({ results: [{ name: "gta6", media_count: 4100000 }, { name: "GTA6Leaks", media_count: "12" }, { nope: 1 }] }),
    [{ tag: "gta6", mediaCount: 4100000 }, { tag: "gta6leaks", mediaCount: 12 }]);
  assert.deepEqual(parseIgTagSearch({ tags: [{ name: "gtavi", media_count: 900 }] }), [{ tag: "gtavi", mediaCount: 900 }]);
  assert.deepEqual(parseIgTagSearch(null), []);
});

test("parseIgTagInfo: media count and every post found anywhere in the sections, once each", () => {
  const media = (code, extra = {}) => ({ media: { code, taken_at: 1766000000, like_count: 500, comment_count: 20, play_count: 90000,
    caption: { text: "Headliners #gta6" }, user: { username: "lore" }, video_duration: 31.5, ...extra } });
  const json = { data: { name: "gta6", media_count: 4100000,
    top: { sections: [{ layout_content: { medias: [media("AAA"), media("BBB", { play_count: null, ig_play_count: 1200 })] } }] },
    recent: { sections: [{ layout_content: { medias: [media("AAA")] } }] } } };
  const out = parseIgTagInfo(json);
  assert.equal(out.mediaCount, 4100000);
  assert.deepEqual(out.posts.map(p => p.postId), ["AAA", "BBB"]);
  assert.deepEqual(out.posts[0], { platform: "instagram", postId: "AAA", url: "https://www.instagram.com/reel/AAA/", creator: "lore",
    creatorId: "lore", caption: "Headliners #gta6", postedAt: 1766000000, duration: 31.5, views: 90000, likes: 500, comments: 20 });
  assert.equal(out.posts[1].views, 1200);
});

test("parseIgTagInfo: empty or logged-out answer", () => {
  assert.deepEqual(parseIgTagInfo({ status: "fail" }), { mediaCount: null, posts: [] });
});

test("parseIgTagInfo: the GraphQL answer the hashtag page loads (top_serp), views null", () => {
  const node = (code) => ({ media: { code, taken_at: 1766100000, like_count: 7000, comment_count: 90, view_count: null,
    media_type: 2, caption: { text: "Road rage #gta6" }, user: { username: "racer" } } });
  const json = { data: { xdt_viewer: {}, xdt_fbsearch__top_serp_graphql: { edges: [{ node: { items: [node("C1"), node("C2")] } }], page_info: {} } } };
  const out = parseIgTagInfo(json);
  assert.equal(out.mediaCount, null);
  assert.deepEqual(out.posts.map(p => [p.postId, p.views, p.likes, p.creator]), [["C1", null, 7000, "racer"], ["C2", null, 7000, "racer"]]);
});
