'use strict';

const FORMATS = [
  ['Comparison', /\bvs\.?(?=\s|$)|\bversus\b|\$[\d,.]+[kmb]?\s*v\.?\s+\$|\bevolution\s+of\b|\bbefore\s*(?:\/|and|&)\s*after\b|\bcheap\s+vs?\.?\s+expensive\b/i],
  ['Ranking & lists', /\btop\s+\d+\b|\brank(?:ing|ed)?\b|\btier\s+list\b|\bbest\s*\/\s*worst\b|\bworst\s*\/\s*best\b|\b\d+\s+things\b/i],
  ['Tips & how-to', /\bhow\s+to\b|\bguides?\b|\btips?\b|\bhacks?\b|\btutorials?\b|\bi\s+wish\s+i\s+knew\b|\byou(?:'|’)re\s+doing\b.*\bwrong\b|\bmistakes?\b|\bfor\s+beginners?\b/i],
  ['Secrets & hidden', /\bsecrets?\b|\bhidden\b|\beaster\s+eggs?\b|\bnobody\s+knows\b|\bdidn(?:'|’)t\s+know\b|\bcreep(?:y|ier|iest)\b/i],
  ['Reaction', /\breact(?:s|ed|ing|ion|ions)?\b|\bwatching\b.*\bfor\s+the\s+first\s+time\b/i],
  ['Challenge & experiment', /\bchallenges?\b|\bi\s+tried\b|\bwhat\s+happens\s+if\b|\bwhat\s+if\b|\b24\s+hours?\b|\bcan\s+(?:i|my)\b|\btesting\b/i],
  ['Story & POV', /\bpov\b|\bstory\s*time\b|\bwhen\s+you\b|\bthat\s+one\b.*\bfriend\b|\bevery\b.*\bever\b/i],
  ['Compilation', /\bcompilations?\b|\bbest\s+moments?\b|\bpart\s+\d+\b|\bmoments?\b/i],
  ['Funny', /\bfunn(?:y|ier|iest)\b|\bcomedy\b|\bmemes?\b|\bfails?\b|\bgone\s+wrong\b|😂|🤣|💀/iu],
];

function categorizeFormat(title) {
  for (const [name, pattern] of FORMATS) {
    if (pattern.test(title)) return name;
  }
  return 'Other';
}

module.exports = { FORMATS, categorizeFormat };
