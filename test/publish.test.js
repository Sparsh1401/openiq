'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { reelParams } = require("../publish");

test('plain reel: media type, caption and cover offset', () => {
  assert.deepEqual(reelParams({ caption: "hi", thumbOffsetMs: 0 }),
    { media_type: "REELS", caption: "hi", thumb_offset: "0" });
});

test('no trial unless asked', () => {
  assert.equal("trial_params" in reelParams({ caption: "hi" }), false);
});

test('trial reel sends graduation strategy as JSON', () => {
  assert.equal(reelParams({ trial: "MANUAL" }).trial_params, '{"graduation_strategy":"MANUAL"}');
  assert.equal(reelParams({ trial: "ss_performance" }).trial_params, '{"graduation_strategy":"SS_PERFORMANCE"}');
});

test('unknown trial strategy is refused', () => {
  assert.throws(() => reelParams({ trial: "auto" }), /trial must be MANUAL or SS_PERFORMANCE/);
});
