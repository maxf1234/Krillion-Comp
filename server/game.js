// Nebulous game engine: rooms, quick match, rounds and scoring.
// Transport-agnostic: a "client" is any object with send(msg) and an id.

const crypto = require('crypto');
const { CATEGORIES } = require('./categories');
const { buildIndex, match } = require('./matcher');
const { answerShare, rarityPoints, speedPoints } = require('./scoring');

const INDEXES = CATEGORIES.map(buildIndex);
const INDEX_BY_ID = new Map(INDEXES.map((ix) => [ix.id, ix]));

const ROUND_CHOICES = [3, 5, 7, 10];
const DEFAULTS = {
  roundMs: 25000, // same 25 seconds as Krillion
  latencyGraceMs: 400, // answers arriving this soon after 0 still count
  revealMs: 12000, // auto-advance after the reveal screen
  reconnectMs: 20000, // how long a dropped player's seat is held
  countdownMs: 3000, // "3, 2, 1" before each round
};

function makeCode() {
  const letters = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I/O to avoid confusion
  let s = '';
  for (let i = 0; i < 4; i++) s += letters[crypto.randomInt(letters.length)];
  return s;
}

function cleanName(name) {
  const n = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 16);
  return n || 'Stargazer';
}

function utcDay(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

// The "Daily Transmission": the same prompt for everyone on a given UTC day.
function dailyCategoryId(date = new Date()) {
  const day = utcDay(date);
  const h = crypto.createHash('sha256').update('nebulous:' + day).digest();
  return INDEXES[h.readUInt32BE(0) % INDEXES.length].id;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

class Room {
  constructor(server, code) {
    this.server = server;
    this.code = code;
    this.players = []; // { id, token, name, client, score, connected, dropTimer }
    this.hostId = null;
    this.settings = { rounds: 5, daily: true };
    this.state = 'lobby'; // lobby | countdown | playing | reveal | finished
    this.roundNo = 0;
    this.plan = [];
    this.round = null;
    this.timer = null;
    this.history = [];
  }

  get opts() {
    return this.server.opts;
  }

  addPlayer(client, name) {
    const p = {
      id: client.id,
      token: crypto.randomBytes(12).toString('hex'),
      name: cleanName(name),
      client,
      score: 0,
      connected: true,
      dropTimer: null,
      wantsNext: false,
      wantsRematch: false,
    };
    this.players.push(p);
    if (!this.hostId) this.hostId = p.id;
    client.roomCode = this.code;
    client.send({ t: 'joined', code: this.code, you: p.id, token: p.token });
    this.broadcastRoom();
    return p;
  }

  player(id) {
    return this.players.find((p) => p.id === id);
  }

  opponentOf(id) {
    return this.players.find((p) => p.id !== id);
  }

  publicState() {
    return {
      t: 'room',
      code: this.code,
      host: this.hostId,
      state: this.state,
      settings: this.settings,
      roundChoices: ROUND_CHOICES,
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        score: p.score,
        connected: p.connected,
      })),
    };
  }

  broadcast(msg) {
    for (const p of this.players) if (p.connected) p.client.send(msg);
  }

  broadcastRoom() {
    this.broadcast(this.publicState());
  }

  clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  updateSettings(byId, s) {
    if (byId !== this.hostId || this.state !== 'lobby') return;
    if (ROUND_CHOICES.includes(Number(s.rounds))) this.settings.rounds = Number(s.rounds);
    if (typeof s.daily === 'boolean') this.settings.daily = s.daily;
    this.broadcastRoom();
  }

  start(byId) {
    if (byId !== this.hostId) return;
    if (this.state !== 'lobby' && this.state !== 'finished') return;
    if (this.players.length < 2 || this.players.some((p) => !p.connected)) {
      this.player(byId)?.client.send({ t: 'error', msg: 'Waiting for a second player.' });
      return;
    }
    for (const p of this.players) {
      p.score = 0;
      p.wantsRematch = false;
    }
    this.history = [];
    this.roundNo = 0;
    const daily = dailyCategoryId();
    const pool = shuffle(INDEXES.map((ix) => ix.id).filter((id) => id !== daily));
    // With the daily prompt on, it always opens the match; otherwise it's
    // just another prompt in the shuffled pool.
    const order = this.settings.daily ? [daily, ...pool] : shuffle([daily, ...pool]);
    this.plan = order.slice(0, this.settings.rounds);
    this.dailyId = this.settings.daily ? daily : null;
    this.nextRound();
  }

  nextRound() {
    this.clearTimer();
    if (this.roundNo >= this.plan.length) return this.finish();
    this.roundNo += 1;
    const categoryId = this.plan[this.roundNo - 1];
    const ix = INDEX_BY_ID.get(categoryId);
    this.state = 'countdown';
    for (const p of this.players) p.wantsNext = false;
    this.round = {
      categoryId,
      prompt: ix.prompt,
      daily: categoryId === this.dailyId,
      startedAt: 0,
      answers: new Map(), // playerId -> { text, at }
    };
    this.broadcastRoom();
    this.broadcast({
      t: 'countdown',
      n: this.roundNo,
      total: this.plan.length,
      ms: this.opts.countdownMs,
    });
    this.timer = setTimeout(() => this.beginAnswering(), this.opts.countdownMs);
  }

  beginAnswering() {
    this.state = 'playing';
    this.round.startedAt = Date.now();
    this.broadcastRoom();
    this.broadcast({
      t: 'round',
      n: this.roundNo,
      total: this.plan.length,
      prompt: this.round.prompt,
      daily: this.round.daily,
      durationMs: this.opts.roundMs,
    });
    this.timer = setTimeout(() => this.reveal(), this.opts.roundMs + this.opts.latencyGraceMs);
  }

  typing(byId) {
    if (this.state !== 'playing' || this.round.answers.has(byId)) return;
    const opp = this.opponentOf(byId);
    if (opp?.connected) opp.client.send({ t: 'opp', status: 'typing' });
  }

  answer(byId, text) {
    if (this.state !== 'playing') return;
    if (this.round.answers.has(byId)) return;
    const clean = String(text || '').trim().slice(0, 60);
    if (!clean) return;
    this.round.answers.set(byId, { text: clean, at: Date.now() });
    this.player(byId).client.send({ t: 'locked', text: clean });
    const opp = this.opponentOf(byId);
    if (opp?.connected) opp.client.send({ t: 'opp', status: 'locked' });
    const active = this.players.filter((p) => p.connected);
    if (active.every((p) => this.round.answers.has(p.id))) this.reveal();
  }

  reveal() {
    if (this.state !== 'playing') return;
    this.clearTimer();
    this.state = 'reveal';
    const { categoryId, startedAt } = this.round;
    const ix = INDEX_BY_ID.get(categoryId);
    const stats = this.server.stats;
    const total = stats.total(categoryId);
    const results = [];
    const toRecord = [];

    for (const p of this.players) {
      const a = this.round.answers.get(p.id);
      const r = { id: p.id, name: p.name, text: a ? a.text : null, answer: null, valid: false,
        rarityPts: 0, speedPts: 0, points: 0, oneIn: null, timeMs: null };
      if (a) {
        r.timeMs = a.at - startedAt;
        const canonical = match(ix, a.text);
        if (canonical) {
          const entry = ix.answers.find((x) => x.name === canonical);
          const share = answerShare(entry.rank, ix.answers.length, stats.count(categoryId, canonical), total);
          r.answer = canonical;
          r.valid = true;
          r.oneIn = Math.max(1, Math.round(1 / share));
          r.rarityPts = rarityPoints(share);
          r.speedPts = speedPoints(this.opts.roundMs - r.timeMs, this.opts.roundMs);
          r.points = r.rarityPts + r.speedPts;
          toRecord.push(canonical);
        }
      }
      p.score += r.points;
      results.push(r);
    }
    for (const c of toRecord) stats.record(categoryId, c);

    const roundSummary = { n: this.roundNo, prompt: this.round.prompt, daily: this.round.daily, results };
    this.history.push(roundSummary);
    const last = this.roundNo >= this.plan.length;
    this.broadcastRoom();
    this.broadcast({
      t: 'reveal',
      ...roundSummary,
      total: this.plan.length,
      last,
      common: this.commonAnswers(ix, 5),
      gems: this.rareGems(ix, 3),
      revealMs: this.opts.revealMs,
    });
    this.timer = setTimeout(() => this.nextRound(), this.opts.revealMs);
  }

  // Most popular answers right now (blended).
  commonAnswers(ix, n) {
    const stats = this.server.stats;
    const total = stats.total(ix.id);
    return ix.answers
      .map((a) => ({ name: a.name, share: answerShare(a.rank, ix.answers.length, stats.count(ix.id, a.name), total) }))
      .sort((a, b) => b.share - a.share)
      .slice(0, n)
      .map((a) => ({ name: a.name, pct: Math.round(a.share * 1000) / 10 }));
  }

  // A few deep cuts from the rarest third, to show what was possible.
  rareGems(ix, n) {
    const tail = ix.answers.slice(Math.floor((ix.answers.length * 2) / 3));
    return shuffle([...tail]).slice(0, n).map((a) => a.name);
  }

  ready(byId) {
    if (this.state !== 'reveal') return;
    const p = this.player(byId);
    p.wantsNext = true;
    this.broadcast({ t: 'ready', id: byId });
    if (this.players.filter((x) => x.connected).every((x) => x.wantsNext)) this.nextRound();
  }

  finish() {
    this.clearTimer();
    this.state = 'finished';
    const [a, b] = this.players;
    let winner = null;
    if (a && b && a.score !== b.score) winner = a.score > b.score ? a.id : b.id;
    this.broadcastRoom();
    this.broadcast({
      t: 'gameOver',
      winner,
      players: this.players.map((p) => ({ id: p.id, name: p.name, score: p.score })),
      history: this.history,
    });
  }

  rematch(byId) {
    if (this.state !== 'finished') return;
    this.player(byId).wantsRematch = true;
    this.broadcast({ t: 'rematchVote', id: byId });
    if (this.players.length === 2 && this.players.every((p) => p.connected && p.wantsRematch)) {
      this.state = 'lobby';
      this.start(this.hostId);
    }
  }

  disconnect(byId) {
    const p = this.player(byId);
    if (!p) return;
    p.connected = false;
    if (this.state === 'lobby' || this.state === 'finished') {
      this.removePlayer(byId);
      return;
    }
    this.broadcast({ t: 'oppDropped', id: byId, ms: this.opts.reconnectMs });
    this.broadcastRoom();
    // If they were the only one we were waiting on, move the round along.
    if (this.state === 'playing') {
      const active = this.players.filter((x) => x.connected);
      if (active.length && active.every((x) => this.round.answers.has(x.id))) this.reveal();
    }
    p.dropTimer = setTimeout(() => this.forfeit(byId), this.opts.reconnectMs);
  }

  reconnect(client, token) {
    const p = this.players.find((x) => x.token === token);
    if (!p || p.connected) return false;
    clearTimeout(p.dropTimer);
    p.dropTimer = null;
    p.client = client;
    p.connected = true;
    // Keep the player's original id so scores/answers line up.
    client.id = p.id;
    client.roomCode = this.code;
    client.send({ t: 'joined', code: this.code, you: p.id, token: p.token, resumed: true });
    this.broadcast({ t: 'oppBack', id: p.id });
    this.broadcastRoom();
    if (this.state === 'playing') {
      const left = this.opts.roundMs - (Date.now() - this.round.startedAt);
      client.send({ t: 'round', n: this.roundNo, total: this.plan.length, prompt: this.round.prompt,
        daily: this.round.daily, durationMs: Math.max(0, left), resumed: true });
      if (this.round.answers.has(p.id)) client.send({ t: 'locked', text: this.round.answers.get(p.id).text });
    }
    return true;
  }

  forfeit(byId) {
    const p = this.player(byId);
    if (!p || p.connected) return;
    this.clearTimer();
    this.removePlayer(byId);
    this.broadcast({ t: 'oppLeft' });
  }

  removePlayer(byId) {
    const p = this.player(byId);
    if (p?.dropTimer) clearTimeout(p.dropTimer);
    this.players = this.players.filter((x) => x.id !== byId);
    if (this.hostId === byId) this.hostId = this.players[0]?.id || null;
    if (this.state !== 'lobby') {
      this.clearTimer();
      this.state = 'lobby';
      for (const x of this.players) x.score = 0;
    }
    if (!this.players.length) {
      this.clearTimer();
      this.server.rooms.delete(this.code);
      return;
    }
    this.broadcastRoom();
  }
}

class GameServer {
  constructor(stats, opts = {}) {
    this.stats = stats;
    this.opts = { ...DEFAULTS, ...opts };
    this.rooms = new Map();
    this.queue = []; // clients waiting for quick match: { client, name }
  }

  roomOf(client) {
    return client.roomCode ? this.rooms.get(client.roomCode) : null;
  }

  createRoom() {
    let code;
    do code = makeCode();
    while (this.rooms.has(code));
    const room = new Room(this, code);
    this.rooms.set(code, room);
    return room;
  }

  leaveQueue(client) {
    this.queue = this.queue.filter((q) => q.client !== client);
  }

  handle(client, msg) {
    if (!msg || typeof msg !== 'object') return;
    const room = this.roomOf(client);
    switch (msg.t) {
      case 'create': {
        if (room) return;
        this.leaveQueue(client);
        this.createRoom().addPlayer(client, msg.name);
        break;
      }
      case 'join': {
        if (room) return;
        const code = String(msg.code || '').toUpperCase().trim();
        const target = this.rooms.get(code);
        if (!target) return client.send({ t: 'error', msg: 'No room with that code.' });
        if (msg.token && target.reconnect(client, msg.token)) return;
        if (target.players.length >= 2) return client.send({ t: 'error', msg: 'That room is full.' });
        if (target.state !== 'lobby') return client.send({ t: 'error', msg: 'That game already started.' });
        this.leaveQueue(client);
        target.addPlayer(client, msg.name);
        break;
      }
      case 'quick': {
        if (room || this.queue.some((q) => q.client === client)) return;
        const waiting = this.queue.shift();
        if (waiting) {
          const r = this.createRoom();
          r.addPlayer(waiting.client, waiting.name);
          r.addPlayer(client, msg.name);
          r.start(r.hostId);
        } else {
          this.queue.push({ client, name: msg.name });
          client.send({ t: 'queued' });
        }
        break;
      }
      case 'cancelQuick':
        this.leaveQueue(client);
        client.send({ t: 'unqueued' });
        break;
      case 'settings':
        room?.updateSettings(client.id, msg);
        break;
      case 'start':
        room?.start(client.id);
        break;
      case 'typing':
        room?.typing(client.id);
        break;
      case 'answer':
        room?.answer(client.id, msg.text);
        break;
      case 'next':
        room?.ready(client.id);
        break;
      case 'rematch':
        room?.rematch(client.id);
        break;
      case 'leave':
        if (room) {
          room.removePlayer(client.id);
          client.roomCode = null;
        }
        this.leaveQueue(client);
        break;
      default:
        break;
    }
  }

  disconnect(client) {
    this.leaveQueue(client);
    this.roomOf(client)?.disconnect(client.id);
  }
}

module.exports = { GameServer, Room, dailyCategoryId, INDEXES, INDEX_BY_ID, ROUND_CHOICES };
