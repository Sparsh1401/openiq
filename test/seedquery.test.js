"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { seedQuery } = require("../shortform");

test("title only: drops stop words, hashtags and emoji, keeps title order", () => {
  assert.equal(seedQuery({ title: "GTA 6 Headliners: Who to Let In for the Most Money 💰 #gta6 #shorts" }),
    "gta 6 headliners let most money");
});

test("tags outweigh one-off title words", () => {
  const q = seedQuery({
    title: "GTA 6: Don't Make This Mistake In Chapter 4 (Missable Pistol)",
    tags: ["GTA 6", "GTA 6 Headliners", "Headliners", "GTA 6 DWNPLY", "DWNPLY K17", "GTA 6 K17 pistol", "GTA 6 missable"],
  });
  const terms = q.split(" ");
  assert.equal(terms.length, 6);
  for (const t of ["gta", "6", "headliners", "dwnply", "missable", "pistol"]) assert.ok(terms.includes(t), `${t} in "${q}"`);
  assert.ok(!terms.includes("make"), `filler title word kept: "${q}"`);
});

test("possessives and curly apostrophes fold to one term", () => {
  assert.equal(seedQuery({ title: "How to Get DWNPLY’s Weapon", tags: ["dwnply's weapon"] }), "dwnply weapon");
});

test("empty seed gives an empty query", () => {
  assert.equal(seedQuery({}), "");
});
