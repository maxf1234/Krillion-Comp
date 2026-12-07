#!/usr/bin/env node
// Prints a health report of the prompt pack, used by the daily content bot
// (see CONTENT_GUIDE.md) and handy for humans too.
//
//   npm run prompts            # table of categories, smallest first
//   npm run prompts -- --json  # same, as JSON
//
// Exits with an error if any prompt file is malformed or too small.

const { loadCategories } = require('../server/categories');
const { buildIndex, check } = require('../server/matcher');

const MIN_ANSWERS = 80;

let categories;
try {
  categories = loadCategories();
} catch (e) {
  console.error('Could not load prompts:', e.message);
  process.exit(1);
}

const problems = [];
const rows = categories.map((c) => {
  const ix = buildIndex(c);
  const lines = c.answers.length;
  const unique = ix.answers.length;
  if (unique < MIN_ANSWERS) problems.push(`${c.id}: only ${unique} answers (minimum ${MIN_ANSWERS})`);
  for (const a of ix.answers) {
    if (check(ix, a.name).answer !== a.name) problems.push(`${c.id}: "${a.name}" doesn't match itself`);
  }
  return { id: c.id, prompt: c.prompt, unique, duplicates: lines - unique, fillers: c.fillers.length, complete: c.complete };
});
// Complete lists can't grow, so they sort last.
rows.sort((a, b) => a.complete - b.complete || a.unique - b.unique);

const total = rows.reduce((n, r) => n + r.unique, 0);
if (process.argv.includes('--json')) {
  console.log(JSON.stringify({ categories: rows.length, answers: total, rows, problems }, null, 2));
} else {
  console.log(`${rows.length} categories, ${total} unique answers\n`);
  console.log('answers  dupes  id                    prompt');
  for (const r of rows) {
    const done = r.complete ? '  (complete, do not expand)' : '';
    console.log(`${String(r.unique).padStart(7)}  ${String(r.duplicates).padStart(5)}  ${r.id.padEnd(20)}  ${r.prompt}${done}`);
  }
  if (problems.length) console.log('\nProblems:\n  ' + problems.join('\n  '));
}
process.exit(problems.length ? 1 : 0);
