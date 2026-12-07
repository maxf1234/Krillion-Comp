// Loads the prompt pack from server/prompts/*.txt.
//
// File format (one file per category, the file name is the category id):
//
//   # Name a fruit              <- first line: the prompt shown to players
//   fillers: fruit, fruits      <- optional: words players may add or leave off
//   complete: yes               <- optional: the list has every real answer (don't expand)
//   Apple                       <- answers, MOST common first
//   Kiwi|Kiwifruit              <- alternate spellings separated by "|"
//   -- deep cuts                <- lines starting with "--" are comments
//
// The order of answers is the built-in ("prior") rarity: the first answer is
// what most people would say, the last is the deepest cut. Real player answers
// then adjust rarity over time (see stats.js / scoring.js). Duplicate answers
// are ignored after their first appearance, so it's safe to append lists.

const fs = require('fs');
const path = require('path');

const PROMPTS_DIR = path.join(__dirname, 'prompts');

function parseCategory(id, text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  let prompt = null;
  let fillers = [];
  let complete = false;
  const answers = [];
  for (const line of lines) {
    if (!line || line.startsWith('--')) continue;
    if (prompt === null && line.startsWith('#')) {
      prompt = line.replace(/^#\s*/, '');
      continue;
    }
    if (/^fillers:/i.test(line)) {
      fillers = line.replace(/^fillers:/i, '').split(',').map((s) => s.trim()).filter(Boolean);
      continue;
    }
    if (/^complete:/i.test(line)) {
      complete = /^complete:\s*(yes|true)\s*$/i.test(line);
      continue;
    }
    answers.push(line);
  }
  if (!prompt) throw new Error(`prompts/${id}.txt: first line must be "# <prompt>"`);
  return { id, prompt, fillers, complete, answers };
}

function loadCategories(dir = PROMPTS_DIR) {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.txt'))
    .sort()
    .map((f) => parseCategory(path.basename(f, '.txt'), fs.readFileSync(path.join(dir, f), 'utf8')));
}

const CATEGORIES = loadCategories();

module.exports = { CATEGORIES, parseCategory, loadCategories };
