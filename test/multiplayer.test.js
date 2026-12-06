const test = require('node:test');
const assert = require('node:assert');
const WebSocket = require('ws');
const { createServer } = require('../server/index');
const { INDEXES } = require('../server/game');

const FAST = { roundMs: 800, latencyGraceMs: 50, revealMs: 300, countdownMs: 50, reconnectMs: 200, quickStartMs: 200 };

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
    for (const w of [...waiters]) {
      if (w.pred(m) && !m._seen) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(m);
      }
    }
  });
  return {
    ws,
    inbox,
    open: new Promise((r) => ws.on('open', r)),
    send: (m) => ws.send(JSON.stringify(m)),
    wait(t, pred = () => true, ms = 4000) {
      const found = inbox.find((m) => m.t === t && pred(m) && !m._seen);
      if (found) {
        found._seen = true;
        return Promise.resolve(found);
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('timeout waiting for ' + t)), ms);
        waiters.push({
          pred: (m) => m.t === t && pred(m),
          resolve: (m) => {
            clearTimeout(timer);
            m._seen = true;
            resolve(m);
          },
        });
      });
    },
  };
}

async function players(port, n) {
  const ps = Array.from({ length: n }, () => player(port));
  await Promise.all(ps.map((p) => p.open));
  return ps;
}

const close = (app, ps) => {
  ps.forEach((p) => p.ws.close());
  app.server.close();
};

const indexFor = (prompt) => INDEXES.find((i) => i.prompt === prompt);

test('5-player private room: invalid answers can be retried, autocorrect, scoring, standings', async () => {
  const app = await start();
  const ps = await players(app.port, 5);
  const [host, ...guests] = ps;

  host.send({ t: 'create', name: 'Astra' });
  const jh = await host.wait('joined');
  host.send({ t: 'settings', rounds: 3, daily: true });
  const joined = [];
  for (const [i, g] of guests.entries()) {
    g.send({ t: 'join', code: jh.code.toLowerCase(), name: i === 0 ? 'Astra' : `P${i}` });
    joined.push(await g.wait('joined'));
  }
  const lobby = await host.wait('room', (m) => m.players.length === 5 && m.settings.rounds === 3);
  assert.equal(new Set(lobby.players.map((p) => p.name)).size, 5, 'duplicate names get made unique');

  guests[0].send({ t: 'start' }); // not host: ignored
  host.send({ t: 'start' });
  const r1 = await host.wait('round');
  assert.equal(r1.daily, true);
  const ix = indexFor(r1.prompt);

  // Invalid answer: told right away, not locked, can try again.
  host.send({ t: 'answer', text: 'zzzz not real' });
  const inv = await host.wait('invalid');
  assert.equal(inv.text, 'zzzz not real');
  assert.equal(host.inbox.some((m) => m.t === 'locked'), false);

  // Live feed reaches everyone else.
  guests[1].send({ t: 'typing' });
  assert.equal((await host.wait('status', (m) => m.id === joined[1].you)).status, 'typing');

  // Now a valid rare answer with a typo -> autocorrected.
  const rare = ix.answers[ix.answers.length - 1].name;
  const typo = rare.length >= 9 ? rare.slice(0, 3) + rare[4] + rare[3] + rare.slice(5) : rare;
  host.send({ t: 'answer', text: typo });
  const locked = await host.wait('locked');
  assert.equal(locked.answer, rare);
  assert.equal(locked.corrected, typo !== rare);
  assert.equal((await guests[0].wait('status', (m) => m.id === jh.you && m.status === 'locked')).status, 'locked');
  host.send({ t: 'answer', text: ix.answers[0].name }); // second answer ignored

  // Three guests answer the most common answer; one stays silent.
  for (const g of guests.slice(0, 3)) g.send({ t: 'answer', text: ix.answers[0].name });

  const rv = await host.wait('reveal');
  assert.equal(rv.results.length, 5);
  assert.equal(rv.results[0].id, jh.you, 'rarest answer ranks first');
  assert.ok(rv.results[0].rarityPts > rv.results[1].rarityPts);
  const silent = rv.results.find((r) => r.id === joined[3].you);
  assert.equal(silent.points, 0);
  assert.equal(silent.valid, false);
  assert.equal(app.stats.count(ix.id, ix.answers[0].name), 3);

  // Everyone ready -> next round right away.
  ps.forEach((p) => p.send({ t: 'next' }));
  const r2 = await host.wait('round', (m) => m.n === 2);
  assert.notEqual(r2.prompt, r1.prompt);

  const over = await host.wait('gameOver', () => true, 8000);
  assert.equal(over.players.length, 5);
  assert.deepEqual(over.winners, [jh.you]);
  assert.equal(over.history.length, 3);

  // Play again needs everyone.
  ps.slice(0, 4).forEach((p) => p.send({ t: 'rematch' }));
  await host.wait('room', (m) => m.players.filter((p) => p.rematch).length === 4);
  ps[4].send({ t: 'rematch' });
  assert.equal((await host.wait('round', (m) => m.n === 1, 4000)).n, 1);
  close(app, ps);
});

test('quick match groups everyone searching and auto-starts', async () => {
  const app = await start();
  const ps = await players(app.port, 3);
  ps[0].send({ t: 'quick', name: 'Nova' });
  const j0 = await ps[0].wait('joined');
  assert.equal(j0.quick, true);
  ps[1].send({ t: 'quick', name: 'Pulsar' });
  ps[2].send({ t: 'quick', name: 'Quasar' });
  const rounds = await Promise.all(ps.map((p) => p.wait('round')));
  assert.equal(new Set(rounds.map((r) => r.prompt)).size, 1);
  assert.equal((await ps[0].wait('room', (m) => m.state === 'playing')).players.length, 3);

  // A latecomer to quick match gets a fresh room, not the one in progress.
  const [late] = await players(app.port, 1);
  late.send({ t: 'quick', name: 'Late' });
  const jl = await late.wait('joined');
  assert.notEqual(jl.code, j0.code);
  close(app, [...ps, late]);
});

test('joining mid-match: watch the current round, play from the next', async () => {
  const app = await start({ ...FAST, roundMs: 600 });
  const [a, b, c] = await players(app.port, 3);
  a.send({ t: 'create', name: 'A' });
  const { code } = await a.wait('joined');
  b.send({ t: 'join', code, name: 'B' });
  await a.wait('room', (m) => m.players.length === 2);
  a.send({ t: 'start' });
  await a.wait('round');

  c.send({ t: 'join', code, name: 'C' });
  const jc = await c.wait('joined');
  await c.wait('spectate');
  c.send({ t: 'answer', text: 'anything' }); // not in this round: ignored
  const rv1 = await a.wait('reveal');
  assert.equal(rv1.results.some((r) => r.id === jc.you), false);

  const r2 = await c.wait('round', (m) => m.n === 2);
  const ix = indexFor(r2.prompt);
  c.send({ t: 'answer', text: ix.answers[0].name });
  const rv2 = await a.wait('reveal', (m) => m.n === 2);
  assert.ok(rv2.results.find((r) => r.id === jc.you).valid);
  close(app, [a, b, c]);
});

test('room errors and leaving', async () => {
  const app = await start();
  const [a, b, c] = await players(app.port, 3);
  c.send({ t: 'join', code: 'QQQQ', name: 'x' });
  assert.match((await c.wait('error')).msg, /No room/);
  a.send({ t: 'create', name: 'A' });
  const { code } = await a.wait('joined');
  a.send({ t: 'start' });
  assert.match((await a.wait('error')).msg, /at least 2/);
  b.send({ t: 'join', code, name: 'B' });
  await b.wait('joined');
  a.send({ t: 'leave' });
  const after = await b.wait('room', (m) => m.players.length === 1);
  assert.equal(after.host, after.players[0].id, 'host passes on');
  close(app, [a, b, c]);
});

test('optional player cap', async () => {
  const app = await start({ ...FAST, maxPlayers: 2 });
  const [a, b, c] = await players(app.port, 3);
  a.send({ t: 'create', name: 'A' });
  const { code } = await a.wait('joined');
  b.send({ t: 'join', code, name: 'B' });
  await b.wait('joined');
  c.send({ t: 'join', code, name: 'C' });
  assert.match((await c.wait('error')).msg, /full/);
  close(app, [a, b, c]);
});

test('match continues when a player leaves, and ends in the lobby if too few remain', async () => {
  const app = await start({ ...FAST, roundMs: 3000 });
  const [a, b, c] = await players(app.port, 3);
  a.send({ t: 'create', name: 'A' });
  const { code } = await a.wait('joined');
  b.send({ t: 'join', code, name: 'B' });
  c.send({ t: 'join', code, name: 'C' });
  await a.wait('room', (m) => m.players.length === 3);
  a.send({ t: 'start' });
  const r = await a.wait('round');
  const ix = indexFor(r.prompt);
  c.send({ t: 'leave' });
  a.send({ t: 'answer', text: ix.answers[0].name });
  b.send({ t: 'answer', text: ix.answers[1].name });
  const rv = await a.wait('reveal'); // round ends without waiting for C
  assert.equal(rv.results.length, 2);
  b.send({ t: 'leave' });
  await a.wait('notice');
  assert.equal((await a.wait('room', (m) => m.state === 'lobby')).players.length, 1);
  close(app, [a, b, c]);
});

test('a dropped player can reconnect mid-match with their token', async () => {
  const app = await start({ ...FAST, roundMs: 2000, reconnectMs: 2000 });
  const [a] = await players(app.port, 1);
  let [b] = await players(app.port, 1);
  a.send({ t: 'create', name: 'A' });
  const { code } = await a.wait('joined');
  b.send({ t: 'join', code, name: 'B' });
  const jb = await b.wait('joined');
  await a.wait('room', (m) => m.players.length === 2);
  a.send({ t: 'start' });
  await b.wait('round');
  b.ws.close();
  await a.wait('dropped');

  [b] = await players(app.port, 1);
  b.send({ t: 'join', code, token: jb.token, name: 'B' });
  const back = await b.wait('joined');
  assert.equal(back.resumed, true);
  assert.equal(back.you, jb.you);
  const resumed = await b.wait('round');
  assert.ok(resumed.durationMs < 2000);
  await a.wait('back');
  close(app, [a, b]);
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
