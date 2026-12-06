// Turns what a player typed into a canonical answer for a category.
//
// Flexible on purpose, so "close enough" answers count:
//   - ignores capitals, accents, punctuation, spaces/hyphens and plurals
//     ("Spider man" = "spider-man" = "Spiderman", "cherries" = "Cherry")
//   - ignores filler words for the category ("beagle dog", "gouda cheese")
//   - ignores word order ("retriever golden")
//   - accepts a distinctive part of a longer answer ("Bedlington" -> Bedlington terrier)
//   - autocorrects small typos, including swapped letters ("Jupter", "Jupietr")
//   - suggests answers for near misses or ambiguous partials ("Did you mean…?")

const GENERIC_FILLERS = new Set(['the', 'a', 'an', 'some', 'my']);
const TOKEN_SYNONYMS = { st: 'saint', mt: 'mount', ft: 'fort', mr: 'mister', n: 'and', w: 'with' };
// A partial answer is accepted outright only if it covers this much of the answer.
const PARTIAL_COVERAGE = 0.55;

function normalize(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // strip accents
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`.]/g, '') // McDonald's -> mcdonalds, Ms. -> ms
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Small singularizer: "grapes"/"grape", "cherries"/"cherry", "boxes"/"box".
function singular(word) {
  if (word.length <= 3) return word;
  if (word.endsWith('ies') && word.length > 4) return word.slice(0, -3) + 'y';
  if (/(ches|shes|xes|sses|zes|oes)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('s') && !/(ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

function tokens(text) {
  const n = normalize(text);
  if (!n) return [];
  return n
    .split(' ')
    .map((w) => singular(TOKEN_SYNONYMS[w] || w))
    .filter((w) => !GENERIC_FILLERS.has(w));
}

// Comparison key: tokens with spaces removed.
function key(text) {
  return tokens(text).join('');
}

// Optimal string alignment distance (Levenshtein + adjacent swaps), with an
// early exit once the distance must exceed `max`.
function distance(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2 = null;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        v = Math.min(v, prev2[j - 2] + 1);
      }
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length];
}

// Typos we autocorrect for a word of this many letters.
function allowedTypos(len) {
  if (len <= 3) return 0;
  if (len <= 8) return 1;
  if (len <= 13) return 2;
  return 3;
}

// Build a lookup for one category. Answers are listed most-common first;
// an entry whose spellings all collide with earlier answers is skipped.
function buildIndex(category) {
  const fillers = new Set((category.fillers || []).flatMap(tokens));
  const answers = []; // { name, rank }
  const exact = new Map(); // key -> answer index
  const fuzzyKeys = []; // [key, answer index]
  const byToken = new Map(); // distinctive word -> Set(answer index)
  const formWords = []; // answer index -> [core words of each spelling]

  const keysFor = (form) => {
    const all = tokens(form);
    const core = all.filter((t) => !fillers.has(t));
    const out = new Set([all.join('')]);
    if (core.length) {
      out.add(core.join(''));
      if (core.length > 1) out.add([...core].sort().join(''));
    }
    return { keys: [...out].filter(Boolean), core: core.length ? core : all };
  };

  for (const line of category.answers) {
    const forms = line.split('|').map((s) => s.trim()).filter(Boolean);
    if (!forms.length) continue;
    const info = forms.map(keysFor);
    const primary = info[0].keys[0];
    if (!primary || exact.has(primary)) continue; // duplicate entry
    const idx = answers.length;
    answers.push({ name: forms[0], rank: idx + 1 });
    formWords.push(info.map((x) => x.core));
    for (const { keys, core } of info) {
      for (const k of keys) {
        if (!exact.has(k)) {
          exact.set(k, idx);
          fuzzyKeys.push([k, idx]);
        }
      }
      if (core.length > 1) {
        for (const t of core) {
          if (t.length < 3) continue;
          if (!byToken.has(t)) byToken.set(t, new Set());
          byToken.get(t).add(idx);
        }
      }
    }
  }
  return { id: category.id, prompt: category.prompt, fillers, answers, exact, fuzzyKeys, byToken, formWords };
}

// How much of an answer the typed words make up, using the shortest spelling
// that contains all of them ("bedlington" is 10 of 17 letters of "Bedlington terrier").
function coverage(index, idx, words) {
  let best = 0;
  for (const form of index.formWords[idx]) {
    if (!words.every((w) => form.includes(w))) continue;
    const total = form.join('').length;
    best = Math.max(best, words.join('').length / total);
  }
  return best;
}

// Answers containing every one of these words (for partial answers).
function partialCandidates(index, words) {
  if (!words.length || words.some((w) => w.length < 3)) return [];
  let result = null;
  for (const w of words) {
    const set = index.byToken.get(w);
    if (!set) return [];
    result = result ? new Set([...result].filter((x) => set.has(x))) : new Set(set);
    if (!result.size) return [];
  }
  return [...result].sort((a, b) => a - b);
}

/**
 * Check a player's answer.
 * Returns one of:
 *   { status: 'exact',     answer }          valid, typed as listed (give or take case/plurals/fillers)
 *   { status: 'corrected', answer }          valid after autocorrecting a typo or completing a partial
 *   { status: 'suggest',   suggestions }     not accepted, but here are close answers
 *   { status: 'invalid' }                    not an answer for this prompt
 */
function check(index, input) {
  const all = tokens(input);
  if (!all.length) return { status: 'invalid' };
  const core = all.filter((t) => !index.fillers.has(t));
  const words = core.length ? core : all;
  const tried = new Set([all.join(''), words.join(''), [...words].sort().join('')]);

  for (const k of tried) {
    if (index.exact.has(k)) return { status: 'exact', answer: index.answers[index.exact.get(k)].name };
  }

  const name = (i) => index.answers[i].name;

  // A distinctive part of a longer answer: "bedlington" -> "Bedlington terrier".
  // Accepted only if it's most of the answer; otherwise offered as a suggestion.
  const partial = partialCandidates(index, words);
  const typed = words.join('').length;
  if (partial.length === 1 && typed >= 5 && coverage(index, partial[0], words) >= PARTIAL_COVERAGE) {
    return { status: 'corrected', answer: name(partial[0]) };
  }

  // Typos: find the closest listed spelling.
  const k = words.join('');
  const max = allowedTypos(k.length);
  const best = new Map(); // answer index -> best distance
  if (k.length >= 4) {
    for (const [candidate, idx] of index.fuzzyKeys) {
      const limit = Math.min(max, allowedTypos(candidate.length)) + 1; // +1 = "did you mean" range
      const d = distance(k, candidate, limit);
      if (d <= limit && (!best.has(idx) || d < best.get(idx))) best.set(idx, d);
    }
  }
  const ranked = [...best.entries()].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  if (ranked.length) {
    const [topIdx, topD] = ranked[0];
    const topLimit = Math.min(max, allowedTypos(Math.min(k.length, name(topIdx).length)));
    const tie = ranked.length > 1 && ranked[1][1] === topD;
    // Typos rarely change the first letter, so only autocorrect when it matches.
    const sameStart = index.fuzzyKeys.some(([c, i]) => i === topIdx && c[0] === k[0] && distance(k, c, topD) === topD);
    if (topD <= topLimit && !tie && sameStart) return { status: 'corrected', answer: name(topIdx) };
  }

  const suggestions = [];
  for (const i of partial.slice(0, 4)) suggestions.push(name(i));
  for (const [i] of ranked) {
    if (suggestions.length >= 4) break;
    if (!suggestions.includes(name(i))) suggestions.push(name(i));
  }
  if (suggestions.length) return { status: 'suggest', suggestions };
  return { status: 'invalid' };
}

// Back-compat helper: the canonical answer if accepted, else null.
function match(index, input) {
  const r = check(index, input);
  return r.status === 'exact' || r.status === 'corrected' ? r.answer : null;
}

module.exports = { normalize, tokens, key, distance, allowedTypos, buildIndex, check, match };
