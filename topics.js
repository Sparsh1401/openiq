"use strict";

const STOP_WORDS = new Set(`
  a about above after again against all am an and any are aren arent as at
  be because been before being below between both but by
  can cannot cant could couldn couldnt
  did didn didnt do does doesn doesnt doing don dont down during
  each few for from further
  had hadn hadnt has hasn hasnt have haven havent having he hed hell hes her
  here heres hers herself him himself his how hows
  i id ill im ive if in into is isn isnt it its itself
  lets me more most mustn mustnt my myself
  no nor not of off on once only or other ought our ours ourselves out over own
  same shan shant she shed shell shes should shouldn shouldnt so some such
  than that thats the their theirs them themselves then there theres these they
  theyd theyll theyre theyve this those through to too
  under until up very was wasn wasnt we wed well were weve weren werent what
  whats when whens where wheres which while who whos whom why whys with won
  wont would wouldn wouldnt you youd youll youre youve your yours yourself yourselves
  video shorts short reel reels viral fyp new part best top ever first every one found play playing plays played finally
  get got make made really just like
`.trim().split(/\s+/));

function tokenize(text) {
  return String(text)
    .toLowerCase()
    .replace(/(?:https?:\/\/|www\.)\S+/g, " ")
    .replace(/#\S+/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function suggestTopics(captions, seedTerms, { max = 8, minPosts = 3 } = {}) {
  const seeds = Array.isArray(seedTerms) ? seedTerms : [];
  const shortestSeed = seeds.reduce((shortest, term) => {
    const value = String(term);
    return shortest === null || value.length < shortest.length ? value : shortest;
  }, null) || "";
  // Seed words, plus the seed written as one word ("gta 6" -> "gta6"), are the niche itself, not a topic.
  // The searched words are the subject, not a topic: also drop their singular/plural and joined-up
  // spellings ("air fryer recipes" also drops "recipe", "airfryer", "fryerrecipes").
  const parts = tokenize(shortestSeed);
  const seedWords = new Set(parts.flatMap(w => [w, w.replace(/s$/, ""), w + "s"]));
  for (let i = 0; i + 1 < parts.length; i++) seedWords.add(parts[i] + parts[i + 1]);
  seedWords.add(parts.join(""));
  const rawWords = new Set();

  const captionWords = (Array.isArray(captions) ? captions : []).map((caption) => {
    const words = tokenize(caption).filter((word) => (
      word.length >= 3 &&
      !/^\d+$/.test(word) &&
      !STOP_WORDS.has(word) &&
      !seedWords.has(word)
    ));
    for (const word of words) rawWords.add(word);
    return words;
  });

  const groups = new Map();
  captionWords.forEach((words, captionIndex) => {
    for (const word of words) {
      let topic = word;
      if (word.endsWith("ing") && word.length > 5 && rawWords.has(word.slice(0, -3))) {
        topic = word.slice(0, -3);
      } else if (word.endsWith("s") && !word.endsWith("ss") && word.length > 3) {
        topic = word.slice(0, -1);
      }

      if (!groups.has(topic)) {
        groups.set(topic, { captions: new Set(), keywords: new Set() });
      }
      const group = groups.get(topic);
      group.captions.add(captionIndex);
      group.keywords.add(word);
    }
  });

  return [...groups.entries()]
    .map(([topic, group]) => ({
      topic,
      posts: group.captions.size,
      keywords: [...group.keywords].sort(),
    }))
    .filter((item) => item.posts >= minPosts)
    .sort((a, b) => b.posts - a.posts)
    .slice(0, Math.max(0, max));
}

module.exports = { suggestTopics };
