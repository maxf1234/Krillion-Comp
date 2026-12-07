const test = require('node:test');
const assert = require('node:assert');
const { buildIndex, match, check, key } = require('../server/matcher');
const { answerShare, rarityPoints, speedPoints } = require('../server/scoring');
const { CATEGORIES } = require('../server/categories');
const { INDEXES, dailyCategoryId } = require('../server/game');

const fruit = buildIndex(CATEGORIES.find((c) => c.id === 'fruit'));
const planets = buildIndex(CATEGORIES.find((c) => c.id === 'planet-moon'));
const heroes = buildIndex(CATEGORIES.find((c) => c.id === 'superhero'));

test('matches ignoring case, plurals, articles and punctuation', () => {
  assert.equal(match(fruit, 'BANANAS'), 'Banana');
  assert.equal(match(fruit, 'cherries'), 'Cherry');
  assert.equal(match(fruit, 'an apple'), 'Apple');
  assert.equal(match(heroes, 'spider man'), 'Spider-Man');
  assert.equal(match(heroes, 'Spiderman!'), 'Spider-Man');
  assert.equal(match(planets, 'the moon'), 'Moon');
});

test('aliases map to the canonical name', () => {
  assert.equal(match(fruit, 'pitaya'), 'Dragon fruit');
  assert.equal(match(planets, 'Luna'), 'Moon');
});

test('forgives small typos but not nonsense', () => {
  assert.equal(match(planets, 'Jupter'), 'Jupiter');
  assert.equal(match(fruit, 'pinapple'), 'Pineapple');
  assert.equal(match(fruit, 'jabuticabba'), 'Jabuticaba');
  assert.equal(match(fruit, 'car'), null);
  assert.equal(match(fruit, 'xyzzy'), null);
  assert.equal(match(fruit, ''), null);
});

test('short answers need exact spelling', () => {
  assert.equal(match(planets, 'Io'), 'Io');
  assert.equal(match(planets, 'Ia'), null);
});

test('rarer answers are worth more; scores stay in range', () => {
  const n = fruit.answers.length;
  const common = rarityPoints(answerShare(1, n, 0, 0));
  const rare = rarityPoints(answerShare(n, n, 0, 0));
  assert.ok(rare > common, `rare ${rare} > common ${common}`);
  assert.ok(common >= 10 && rare <= 100);
});

test('play data shifts rarity (hybrid)', () => {
  const n = fruit.answers.length;
  const before = answerShare(n, n, 0, 0);
  const after = answerShare(n, n, 500, 1000); // everyone suddenly says it
  assert.ok(rarityPoints(after) < rarityPoints(before));
});

test('speed bonus: faster is more, clamped', () => {
  assert.equal(speedPoints(25000, 25000), 50);
  assert.equal(speedPoints(0, 25000), 0);
  assert.equal(speedPoints(-500, 25000), 0);
  assert.ok(speedPoints(20000, 25000) > speedPoints(5000, 25000));
});

test('every category has a prompt and enough answers; no key collisions across forms', () => {
  assert.ok(INDEXES.length >= 40, 'at least 40 categories');
  for (const ix of INDEXES) {
    assert.ok(ix.prompt.length > 0);
    assert.ok(ix.answers.length >= 80, `${ix.id} has ${ix.answers.length}`);
    for (const a of ix.answers) assert.equal(match(ix, a.name), a.name, `${ix.id}: ${a.name} matches itself`);
  }
  assert.ok(key('Spider-Man') === key('spiderman'));
});

test('daily prompt is stable for a day and varies across days', () => {
  const d = new Date('2026-12-06T10:00:00Z');
  assert.equal(dailyCategoryId(d), dailyCategoryId(new Date('2026-12-06T23:59:00Z')));
  const ids = new Set();
  for (let i = 0; i < 30; i++) ids.add(dailyCategoryId(new Date(Date.UTC(2026, 0, 1 + i))));
  assert.ok(ids.size > 5);
});

test('junk never fuzzy-matches in any category', () => {
  for (const ix of INDEXES) {
    for (const junk of ['zzzz not real', 'asdfgh', 'qwertyuiop', 'xkcd', 'blorptastic']) {
      assert.equal(match(ix, junk), null, `${ix.id} matched "${junk}"`);
    }
  }
});

const ixOf = (id) => INDEXES.find((i) => i.id === id);

test('flexible formatting: fillers, word order, aliases, swapped letters', () => {
  assert.deepEqual(check(ixOf('dog-breed'), 'beagle dog'), { status: 'exact', answer: 'Beagle' });
  assert.deepEqual(check(ixOf('cheese'), 'gouda cheese'), { status: 'exact', answer: 'Gouda' });
  assert.equal(check(ixOf('dog-breed'), 'retriever golden').answer, 'Golden retriever');
  assert.equal(check(ixOf('planet-moon'), 'Jupietr').answer, 'Jupiter');
  assert.equal(check(ixOf('harry-potter'), 'professor snape').answer, 'Snape');
  assert.equal(check(ixOf('dinosaur'), 't rex').answer, 'Tyrannosaurus rex');
  assert.equal(check(ixOf('country'), 'untied states').answer, 'United States');
});

test('autocorrect is strict: only 1-2 letters off', () => {
  const fruit = ixOf('fruit');
  assert.equal(check(fruit, 'banana').status, 'exact');
  assert.deepEqual(check(fruit, 'bananna'), { status: 'corrected', answer: 'Banana' }); // 1 off
  assert.deepEqual(check(fruit, 'strawbery'), { status: 'corrected', answer: 'Strawberry' }); // 1 off
  assert.equal(check(ixOf('planet-moon'), 'jupietr').answer, 'Jupiter'); // swapped letters = 1
  assert.equal(check(ixOf('dog-breed'), 'golden retreiver').answer, 'Golden retriever'); // 2 off, long
  // 3+ letters off: rejected.
  assert.equal(check(fruit, 'strwbry').status, 'invalid');
  assert.equal(check(ixOf('dog-breed'), 'goldn retrevr').status, 'invalid');
  // Short answers (4-7 letters) allow only 1.
  assert.equal(check(fruit, 'bnna').status, 'invalid');
  // Partial names don't count.
  assert.equal(check(ixOf('dog-breed'), 'bedlington').status, 'invalid');
  assert.equal(check(ixOf('harry-potter'), 'weasley').status, 'invalid');
  assert.equal(check(ixOf('board-game'), 'house').status, 'invalid');
  // Close but ambiguous, or a different first letter: offer choices, don't accept.
  const sport = check(ixOf('sport'), 'baetball');
  assert.equal(sport.status, 'suggest');
  assert.ok(sport.suggestions.includes('Basketball'));
  assert.equal(check(ixOf('body-part'), 'river').status, 'suggest');
});

test('answer lists are big', () => {
  const total = INDEXES.reduce((n, ix) => n + ix.answers.length, 0);
  assert.ok(INDEXES.length >= 40, `${INDEXES.length} categories`);
  assert.ok(total >= 10000, `${total} answers`);
});
