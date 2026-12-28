"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { suggestTopics } = require("../topics");

const workoutCaptions = [
  "Home workout core secrets for stronger abs",
  "Home workout core secret revealed",
  "Home workout mobility secrets and stretches",
  "Home workout core strength training without equipment",
  "Home workout strength routines for busy mornings",
  "Home workout mobility flow for stiff hips",
  "Home workout core balance challenge",
  "Home workout cardio intervals indoors",
  "Home workout cardio endurance session",
  "Home workout cardio recovery stretching routine",
];

const phoneReviewCaptions = [
  "Phone review camera secrets for night shots",
  "Phone review camera secret comparison",
  "Phone review battery endurance test",
  "Phone review battery charging speed test",
  "Phone review display brightness outdoors",
  "Phone review display color accuracy",
  "Phone review performance gaming benchmarks",
  "Phone review performance thermals under load",
  "Phone review speaker quality and volume",
  "Phone review software updates and support",
];

test("only words from the shortest seed term are excluded", () => {
  const result = suggestTopics(workoutCaptions, ["home workout", "home workout core"]);
  assert(!result.some((item) => item.topic === "home"));
  assert(!result.some((item) => item.topic === "workout"));
  assert(result.some((item) => item.topic === "core"));
});

test("common and video stop words are excluded", () => {
  const captions = Array(3).fill("This video is really just the best one");
  assert.deepEqual(suggestTopics(captions, []), []);
});

test("plural s variants merge with caption-level counts", () => {
  const result = suggestTopics(workoutCaptions, ["home workout"]);
  const secret = result.find((item) => item.topic === "secret");
  assert.equal(secret.posts, 3);
  assert.deepEqual(secret.keywords, ["secret", "secrets"]);
});

test("minPosts is respected", () => {
  const result = suggestTopics(workoutCaptions, ["home workout"], { minPosts: 3 });
  assert(result.every((item) => item.posts >= 3));
  assert(!result.some((item) => item.topic === "mobility"));
  assert(!result.some((item) => item.topic === "strength"));
});

test("results are ordered by posts and repeated words count once per caption", () => {
  const captions = [
    "alpha alpha alpha delta delta",
    "alpha beta",
    "alpha beta",
    "alpha beta gamma",
    "gamma",
  ];
  const result = suggestTopics(captions, [], { minPosts: 2 });
  assert.deepEqual(result.map((item) => item.topic), ["alpha", "beta", "gamma"]);
  assert.deepEqual(result.map((item) => item.posts), [4, 3, 2]);
  assert(!result.some((item) => item.topic === "delta"));
});

test("max is respected", () => {
  const captions = ["alpha", "alpha beta", "alpha beta", "alpha beta gamma", "gamma"];
  const result = suggestTopics(captions, [], { minPosts: 2, max: 2 });
  assert.equal(result.length, 2);
  assert.deepEqual(result.map((item) => item.topic), ["alpha", "beta"]);
});

test("empty input returns an empty array", () => {
  assert.deepEqual(suggestTopics([], ["home workout"]), []);
  assert.deepEqual(suggestTopics(phoneReviewCaptions.slice(0, 0), []), []);
});

test("searched words are excluded in plural, singular and joined-up spellings", () => {
  const caps = ["Airfryer chicken recipe", "best air fryer recipe chicken", "chicken wings airfryer", "Air fryer recipes: chicken"];
  const topics = suggestTopics(caps, ["air fryer recipes"], { minPosts: 2 }).map(t => t.topic);
  assert.deepEqual(topics, ["chicken"]);
});
