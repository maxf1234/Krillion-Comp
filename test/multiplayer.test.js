const test = require('node:test');
const assert = require('node:assert');
const WebSocket = require('ws');
const { createServer } = require('../server/index');

const FAST = { roundMs: 600, latencyGraceMs: 50, revealMs: 300, countdownMs: 50, reconnectMs: 200 };

function start(opts = FAST) {
  const app = createServer({ gameOpts: opts });
  return new Promise((resolve) => app.server.listen(0, () => resolve({ ...app, port: app.server.address().port })));
}

function player(port) {
  const ws = new WebSocket(`ws://localhost:${port}/ws`);
  const inbox = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    inbox.push(m);
    for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
  });
  const p = {
    ws,
    inbox,
    open: new Promise((r) => ws.on('open', r)),
    send: (m) => ws.send(JSON.stringify(m)),
    wait(t, pred = () => true, ms = 3000) {
      const found = inbox.find((m) => m.t === t && pred(m) && !m._seen);
      if (found) { found._seen = true; return Promise.resolve(found); }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout waiting for ' + t)), ms);
        waiters.push({ pred: (m) => m.t === t && pred(m), resolve: (m) => { clearTimeout(timer); m._seen = true; resolve(m); } });
      });
    },
  };
  return p;
}

test('full private-room match: join by code, answers, scoring, game over', async () => {
  const app = await start();
  const a = player(app.port);
  const b = player(app.port);
  await Promise.all([a.open, b.open]);

  a.send({ t: 'create', name: 'Astra' });
  const ja = await a.wait('joined');
  assert.match(ja.code, /^[A-Z]{4}$/);

  a.send({ t: 'settings', rounds: 3, daily: true });
  b.send({ t: 'join', code: ja.code.toLowerCase(), name: 'Bolt' });
  const jb = await b.wait('joined');
  await a.wait('room', (m) => m.players.length === 2 && m.settings.rounds === 3);

  // Guest can't change settings or start.
  b.send({ t: 'settings', rounds: 10 });
  b.send({ t: 'start' });
  a.send({ t: 'start' });

  const r1 = await a.wait('round');
  assert.equal(r1.total, 3);
  assert.equal(r1.daily, true, 'first round is the Daily Transmission');

  // Live opponent feed.
  b.send({ t: 'typing' });
  assert.equal((await a.wait('opp')).status, 'typing');

  a.send({ t: 'answer', text: 'zzzz not real' });
  assert.equal((await b.wait('opp', (m) => m.status === 'locked')).status, 'locked');
  // Second answer from the same player is ignored.
  a.send({ t: 'answer', text: 'another' });

  const { INDEX_BY_ID } = require('../server/game');
  const { INDEXES } = require('../server/game');
  const ix = INDEXES.find((i) => i.prompt === r1.prompt);
  const rare = ix.answers[ix.answers.length - 1].name;
  b.send({ t: 'answer', text: rare });

  const rv = await a.wait('reveal');
  const ra = rv.results.find((r) => r.id === ja.you);
  const rb = rv.results.find((r) => r.id === jb.you);
  assert.equal(ra.valid, false);
  assert.equal(ra.points, 0);
  assert.equal(ra.text, 'zzzz not real');
  assert.equal(rb.valid, true);
  assert.equal(rb.answer, rare);
  assert.ok(rb.rarityPts >= 80, 'deep cut scores high rarity');
  assert.ok(rb.speedPts > 0);
  assert.equal(rb.points, rb.rarityPts + rb.speedPts);
  assert.equal(rv.common.length, 5);
  assert.ok(app.stats.count(ix.id, rare) === 1, 'answer recorded for hybrid rarity');
  assert.ok(INDEX_BY_ID.has(ix.id));

  // Both ready -> next round immediately; then let the rest time out.
  a.send({ t: 'next' });
  b.send({ t: 'next' });
  const r2 = await a.wait('round', (m) => m.n === 2);
  assert.notEqual(r2.prompt, r1.prompt);

  const over = await a.wait('gameOver', () => true, 6000);
  assert.equal(over.history.length, 3);
  assert.equal(over.winner, jb.you);
  const bScore = over.players.find((p) => p.id === jb.you).score;
  assert.equal(bScore, rb.points, 'no-answer rounds score 0');

  // Rematch requires both.
  a.send({ t: 'rematch' });
  await b.wait('rematchVote');
  b.send({ t: 'rematch' });
  const again = await a.wait('round', (m) => m.n === 1, 3000);
  assert.equal(again.n, 1);

  a.ws.close(); b.ws.close();
  app.server.close();
});

test('quick match pairs two strangers and starts automatically', async () => {
  const app = await start();
  const a = player(app.port);
  const b = player(app.port);
  await Promise.all([a.open, b.open]);
  a.send({ t: 'quick', name: 'Nova' });
  await a.wait('queued');
  b.send({ t: 'quick', name: 'Pulsar' });
  const [ra, rb] = await Promise.all([a.wait('round'), b.wait('round')]);
  assert.equal(ra.prompt, rb.prompt);
  assert.equal(ra.total, 5);
  a.ws.close(); b.ws.close();
  app.server.close();
});

test('room errors: bad code, full room', async () => {
  const app = await start();
  const [a, b, c] = [player(app.port), player(app.port), player(app.port)];
  await Promise.all([a.open, b.open, c.open]);
  c.send({ t: 'join', code: 'QQQQ', name: 'x' });
  assert.match((await c.wait('error')).msg, /No room/);
  a.send({ t: 'create', name: 'A' });
  const { code } = await a.wait('joined');
  b.send({ t: 'join', code, name: 'B' });
  await b.wait('joined');
  c.send({ t: 'join', code, name: 'C' });
  assert.match((await c.wait('error')).msg, /full/);
  [a, b, c].forEach((p) => p.ws.close());
  app.server.close();
});

test('a dropped player can reconnect mid-match with their token', async () => {
  const app = await start({ ...FAST, roundMs: 2000, reconnectMs: 2000 });
  const a = player(app.port);
  let b = player(app.port);
  await Promise.all([a.open, b.open]);
  a.send({ t: 'create', name: 'A' });
  const { code } = await a.wait('joined');
  b.send({ t: 'join', code, name: 'B' });
  const jb = await b.wait('joined');
  await a.wait('room', (m) => m.players.length === 2);
  a.send({ t: 'start' });
  await b.wait('round');
  b.ws.close();
  await a.wait('oppDropped');

  b = player(app.port);
  await b.open;
  b.send({ t: 'join', code, token: jb.token, name: 'B' });
  const back = await b.wait('joined');
  assert.equal(back.resumed, true);
  assert.equal(back.you, jb.you);
  const resumed = await b.wait('round');
  assert.ok(resumed.durationMs < 2000);
  await a.wait('oppBack');
  a.ws.close(); b.ws.close();
  app.server.close();
});

test('http serves the app, room links, and daily prompt', async () => {
  const app = await start();
  const base = `http://localhost:${app.port}`;
  assert.match(await (await fetch(base + '/')).text(), /NEBULOUS/);
  assert.match(await (await fetch(base + '/r/ABCD')).text(), /NEBULOUS/);
  assert.ok((await (await fetch(base + '/api/daily')).json()).prompt);
  assert.equal((await fetch(base + '/../package.json')).status, 404);
  app.server.close();
});
