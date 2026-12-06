// Turns what a player typed into a canonical answer for a category, forgiving
// capitals, punctuation, accents, plurals and small typos.

function normalize(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '') // strip accents
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’`.]/g, '') // McDonald's -> mcdonalds, Ms. -> ms
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/^(the|a|an) /, '')
    .trim();
}

// Very small singularizer: good enough to treat "grapes"/"grape",
// "cherries"/"cherry", "boxes"/"box" as the same answer.
function singular(word) {
  if (word.length <= 3) return word;
  if (word.endsWith('ies') && word.length > 4) return word.slice(0, -3) + 'y';
  if (/(ches|shes|xes|sses|zes|oes)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('s') && !/(ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

// Comparison key: normalized, each word singularized, spaces removed so that
// "spider man", "spider-man" and "spiderman" all match.
function key(text) {
  const n = normalize(text);
  if (!n) return '';
  return n.split(' ').map(singular).join('');
}

function levenshtein(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      rowMin = Math.min(rowMin, cur[j]);
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

// How many typos we forgive for a word of this length.
function allowedTypos(len) {
  if (len <= 3) return 0;
  if (len <= 7) return 1;
  return 2;
}

// Build a lookup for one category. Answers are listed most-common first;
// duplicates (same key) are ignored after the first occurrence.
function buildIndex(category) {
  const answers = []; // { name, rank }
  const exact = new Map(); // key -> answer index
  const keys = []; // [key, answer index] for fuzzy search
  for (const line of category.answers) {
    const forms = line.split('|').map((s) => s.trim()).filter(Boolean);
    const formKeys = forms.map(key).filter(Boolean);
    if (formKeys.some((k) => exact.has(k))) continue; // duplicate entry
    const idx = answers.length;
    answers.push({ name: forms[0], rank: idx + 1 });
    for (const k of formKeys) {
      if (!exact.has(k)) {
        exact.set(k, idx);
        keys.push([k, idx]);
      }
    }
  }
  return { id: category.id, prompt: category.prompt, answers, exact, keys };
}

// Returns the canonical answer name, or null if not a valid answer.
function match(index, input) {
  const k = key(input);
  if (!k) return null;
  if (index.exact.has(k)) return index.answers[index.exact.get(k)].name;
  const max = allowedTypos(k.length);
  if (max === 0) return null;
  let best = null;
  let bestDist = max + 1;
  for (const [candidate, idx] of index.keys) {
    // Don't let a typo turn a short guess into a different short answer.
    const limit = Math.min(max, allowedTypos(candidate.length));
    if (limit === 0) continue;
    const d = levenshtein(k, candidate, limit);
    if (d <= limit && d < bestDist) {
      bestDist = d;
      best = idx;
      if (d === 1 && max === 1) break;
    }
  }
  return best === null ? null : index.answers[best].name;
}

module.exports = { normalize, key, levenshtein, buildIndex, match };
