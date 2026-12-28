'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { categorizeFormat } = require("../formats");

const cases = [
  ['$1 v $1,000,000 Car In GTA 6', 'Comparison'],
  ['Evolution of Physics: GTA 6 VS GTA 4', 'Comparison'],
  ['Ranking GTA 6 glitches', 'Ranking & lists'],
  ['Top 10 budget phones 2026', 'Ranking & lists'],
  ['How To Rob Bank Vaults In GTA 6', 'Tips & how-to'],
  ['15 mechanics I wish I knew sooner', 'Tips & how-to'],
  ['The CREEPIEST Secret in GTA 6!', 'Secrets & hidden'],
  ['Kai Cenat reacts to the trailer', 'Reaction'],
  ['What Happens If You Crouch in a Pool?', 'Challenge & experiment'],
  ['I tried the viral pasta recipe', 'Challenge & experiment'],
  ['POV: your mom finds your report card', 'Story & POV'],
  ['That One Gym Friend', 'Story & POV'],
  ['Best Moments Compilation Part 3', 'Compilation'],
  ['Gameplay gone wrong 😂', 'Funny'],
  ['Map of all players', 'Other'],
  ['Cheap vs Expensive Coffee Machines', 'Comparison'],
  ['10 Things You Should See in Rome', 'Ranking & lists'],
  ['Beginner Photography Tutorial: 7 Tips', 'Tips & how-to'],
  ['The Hidden Meaning Behind Famous Logos', 'Secrets & hidden'],
  ['My Quiet Morning Routine', 'Other'],
];

for (const [title, expected] of cases) {
  test(`${title} -> ${expected}`, () => {
    assert.equal(categorizeFormat(title), expected);
  });
}

test('regression: lone "V" in a game name is not a comparison', () => {
  assert.strictEqual(categorizeFormat('GTA V story mode speedrun tips'), 'Tips & how-to');
  assert.strictEqual(categorizeFormat('Playing GTA V in 2026'), 'Other');
});
test('regression: unrelated emoji do not count as Funny', () => {
  assert.strictEqual(categorizeFormat('Mom Surprised Him 😱'), 'Other');
  assert.strictEqual(categorizeFormat('Ranking five funniest gift moments'), 'Ranking & lists');
  assert.strictEqual(categorizeFormat('The funniest clip 🤣'), 'Funny');
});
