// Turns what a player typed into a canonical answer for a category.
//
// Forgiving about formatting, strict about spelling:
//   - ignores capitals, accents, punctuation, spaces/hyphens and plurals
//     ("Spider man" = "spider-man" = "Spiderman", "cherries" = "Cherry")
//   - ignores filler words for the category ("beagle dog", "gouda cheese")
//   - ignores word order ("retriever golden")
//   - autocorrects small typos ONLY: 1 letter off for short answers, at most
//     2 for long ones, swapped letters count as 1 ("Jupter", "Jupietr")
//   - when a 1-2 letter typo is ambiguous, offers "Did you mean…?" choices
// Partial answers ("Bedlington" for Bedlington terrier) are not accepted.

const GENERIC_FILLERS = new Set(['the', 'a', 'an', 'some', 'my']);
const TOKEN_SYNONYMS = { st: 'saint', mt: 'mount', ft: 'fort', mr: 'mister', n: 'and', w: 'with' };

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

// How many letters off an answer can be and still be autocorrected.
// Kept strict on purpose: never more than 2 letters.
//   1-3 letters: must be exact   4-7 letters: 1 off   8+ letters: up to 2 off
const MAX_TYPOS = 2;
function allowedTypos(len) {
  if (len <= 3) return 0;
  if (len <= 7) return 1;
  return MAX_TYPOS;
}

// Build a lookup for one category. Answers are listed most-common first;
// an entry whose spellings all collide with earlier answers is skipped.
function buildIndex(category) {
  const fillers = new Set((category.fillers || []).flatMap(tokens));
  const answers = []; // { name, rank }
  const exact = new Map(); // key -> answer index
  const fuzzyKeys = []; // [key, answer index]

  const keysFor = (form) => {
    const all = tokens(form);
    const core = all.filter((t) => !fillers.has(t));
    const out = new Set([all.join('')]);
    if (core.length) {
      out.add(core.join(''));
      if (core.length > 1) out.add([...core].sort().join(''));
    }
    return { keys: [...out].filter(Boolean) };
  };

  for (const line of category.answers) {
    const forms = line.split('|').map((s) => s.trim()).filter(Boolean);
    if (!forms.length) continue;
    const info = forms.map(keysFor);
    const primary = info[0].keys[0];
    if (!primary || exact.has(primary)) continue; // duplicate entry
    const idx = answers.length;
    answers.push({ name: forms[0], rank: idx + 1 });
    for (const { keys } of info) {
      for (const k of keys) {
        if (!exact.has(k)) {
          exact.set(k, idx);
          fuzzyKeys.push([k, idx]);
        }
      }
    }
  }
  return { id: category.id, prompt: category.prompt, fillers, answers, exact, fuzzyKeys };
}

/**
 * Check a player's answer.
 * Returns one of:
 *   { status: 'exact',     answer }          valid, typed as listed (give or take case/plurals/fillers)
 *   { status: 'corrected', answer }          valid after autocorrecting a 1-2 letter typo
 *   { status: 'suggest',   suggestions }     not accepted; answers 1-2 letters away to pick from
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

  // Typos: find listed spellings at most 1-2 letters away (see allowedTypos).
  const k = words.join('');
  const max = allowedTypos(k.length);
  const near = new Map(); // answer index -> fewest letters off
  if (max > 0) {
    for (const [candidate, idx] of index.fuzzyKeys) {
      const limit = Math.min(max, allowedTypos(candidate.length));
      if (limit === 0) continue;
      const d = distance(k, candidate, limit);
      if (d <= limit && (!near.has(idx) || d < near.get(idx))) near.set(idx, d);
    }
  }
  const ranked = [...near.entries()].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  if (!ranked.length) return { status: 'invalid' };

  // Autocorrect only when there's one clear closest answer and the first
  // letter matches (typos rarely change it). Otherwise offer the close
  // answers as "Did you mean…?" choices.
  const [topIdx, topD] = ranked[0];
  const tie = ranked.length > 1 && ranked[1][1] === topD;
  const sameStart = index.fuzzyKeys.some(([c, i]) => i === topIdx && c[0] === k[0] && distance(k, c, topD) === topD);
  if (!tie && sameStart) return { status: 'corrected', answer: name(topIdx) };
  return { status: 'suggest', suggestions: ranked.slice(0, 3).map(([i]) => name(i)) };
}

// Back-compat helper: the canonical answer if accepted, else null.
function match(index, input) {
  const r = check(index, input);
  return r.status === 'exact' || r.status === 'corrected' ? r.answer : null;
}

module.exports = { normalize, tokens, key, distance, allowedTypos, buildIndex, check, match };
