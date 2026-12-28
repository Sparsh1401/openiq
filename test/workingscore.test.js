"use strict";

const test = require("node:test");
const assert = require("node:assert");
const { workingScore } = require("../shortform");

test("combines breakout, views/hour, and engagement", () => {
  // breakout=10: 50 * (log10(10) / 3) = 50/3.
  // vph=99: 30 * (log10(100) / 4) = 30 * 2/4 = 15.
  // engagement=0.05: 20 * (0.05 / 0.1) = 10.
  // Total weight is 100, so round((50/3 + 15 + 10) * 100/100) = round(41.666...) = 42.
  assert.strictEqual(workingScore({ breakout: 10, vph: 99, engagement: 0.05 }), 42);
});

test("full marks cap at 100", () => {
  // 50 * (3/3) + 30 * (4/4) + 20 * (0.1/0.1) = 50 + 30 + 20 = 100.
  assert.strictEqual(workingScore({ breakout: 1000, vph: 9999, engagement: 0.1 }), 100);

  // Each value exceeds its full-mark threshold, so each clamp01(...) is 1: 50 + 30 + 20 = 100.
  assert.strictEqual(workingScore({ breakout: 1000000, vph: 1000000, engagement: 1 }), 100);
});

test("re-weights breakout when vph and engagement are missing", () => {
  // breakout=100 contributes 50 * (log10(100) / 3) = 100/3.
  // Only breakout's weight of 50 remains: round((100/3) * 100/50) = round(66.666...) = 67.
  assert.strictEqual(workingScore({ breakout: 100, vph: null, engagement: null }), 67);
});

test("returns null when every part is missing", () => {
  // No parts means total weight w=0, which takes the function's null branch.
  assert.strictEqual(workingScore({ breakout: null, vph: null, engagement: null }), null);
});

test("higher breakout never lowers the score for five increasing values", () => {
  const breakouts = [1, 10, 100, 1000, 10000];
  // With only breakout present, the hand-calculated scores are:
  // 0, round(100/3)=33, round(200/3)=67, 100, and 100 (the last value is capped).
  const scores = breakouts.map((breakout) => workingScore({ breakout, vph: null, engagement: null }));
  assert.deepStrictEqual(scores, [0, 33, 67, 100, 100]);
  for (let i = 1; i < scores.length; i++) {
    assert.ok(scores[i] >= scores[i - 1], `${breakouts[i]} must not score below ${breakouts[i - 1]}`);
  }
});

test("results are integers from 0 through 100", () => {
  const inputs = [
    { breakout: 1, vph: 0, engagement: 0 },
    { breakout: 12, vph: 345, engagement: 0.023 },
    { breakout: 1000000000, vph: 1000000000, engagement: 1 },
  ];
  for (const input of inputs) {
    const score = workingScore(input);
    assert.ok(Number.isInteger(score), `expected an integer, got ${score}`);
    assert.ok(score >= 0 && score <= 100, `expected 0..100, got ${score}`);
  }
});
