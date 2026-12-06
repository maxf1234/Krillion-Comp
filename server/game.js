// Nebulous game engine: rooms of 2+ players (no upper limit), quick match,
// rounds and scoring. Transport-agnostic: a "client" is any object with
// send(msg) and an id.

const crypto = require('crypto');
const { CATEGORIES } = require('./categories');
const { buildIndex, check } = require('./matcher');
const { answerShare, rarityPoints, speedPoints } = require('./scoring');

const INDEXES = CATEGORIES.map(buildIndex);
const INDEX_BY_ID = new Map(INDEXES.map((ix) => [ix.id, ix]));

const MIN_PLAYERS = 2;
const ROUND_CHOICES = [3, 5, 7, 10];
const DEFAULTS = {
  roundMs: 25000, // same 25 seconds as Krillion
  latencyGraceMs: 400, // answers arriving this soon after 0 still count
  revealMs: 12000, // auto-advance after the reveal screen
  reconnectMs: 20000, // how long a dropped player's seat is held
  countdownMs: 3000, // "3, 2, 1" before each round
  quickStartMs: 10000, // quick match: wait this long for more players once 2 are in
  maxAttempts: 30, // invalid tries allowed per round (stops spam)
  maxPlayers: 0, // 0 = no limit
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
  const h = crypto.createHash('sha256').update('nebulous:' + utcDay(date)).digest();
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
  constructor(server, code, { quick = false } = {}) {
    this.server = server;
    this.code = code;
    this.quick = quick; // public quick-match room: starts itself
    this.players = []; // see addPlayer
    this.hostId = null;
    this.settings = { rounds: 5, daily: true };
    this.state = 'lobby'; // lobby | countdown | playing | reveal | finished
    this.roundNo = 0;
    this.plan = [];
    this.round = null;
    this.timer = null;
    this.autoStart = null; // { at, timer } for quick rooms
    this.history = [];
  }

  get opts() {
    return this.server.opts;
  }

  get connected() {
    return this.players.filter((p) => p.connected);
  }

  get inMatch() {
    return ['countdown', 'playing', 'reveal'].includes(this.state);
  }

  isFull() {
    return this.opts.maxPlayers > 0 && this.players.length >= this.opts.maxPlayers;
  }

  addPlayer(client, name) {
    const p = {
      id: client.id,
      token: crypto.randomBytes(12).toString('hex'),
      name: this.uniqueName(cleanName(name)),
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
    client.send({ t: 'joined', code: this.code, you: p.id, token: p.token, quick: this.quick });
    // Joining mid-match: you play from the next round, starting at 0.
    if (this.inMatch) {
      client.send({ t: 'spectate', n: this.roundNo, total: this.plan.length });
    }
    this.broadcastRoom();
    this.maybeAutoStart();
    return p;
  }

  uniqueName(name) {
    const taken = new Set(this.players.map((p) => p.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; ; i++) {
      const n = `${name.slice(0, 13)} ${i}`;
      if (!taken.has(n.toLowerCase())) return n;
    }
  }

  player(id) {
    return this.players.find((p) => p.id === id);
  }

  publicState() {
    return {
      t: 'room',
      code: this.code,
      quick: this.quick,
      host: this.hostId,
      state: this.state,
      settings: this.settings,
      roundChoices: ROUND_CHOICES,
      minPlayers: MIN_PLAYERS,
      maxPlayers: this.opts.maxPlayers,
      autoStartAt: this.autoStart ? this.autoStart.at : null,
      round: this.roundNo,
      totalRounds: this.plan.length,
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        score: p.score,
        connected: p.connected,
        playing: this.round ? this.round.participants.has(p.id) : false,
        rematch: p.wantsRematch,
      })),
    };
  }

  broadcast(msg, exceptId = null) {
    for (const p of this.players) if (p.connected && p.id !== exceptId) p.client.send(msg);
  }

  broadcastRoom() {
    // serverNow lets clients convert autoStartAt into their own clock.
    this.broadcast({ ...this.publicState(), serverNow: Date.now() });
  }

  clearTimer() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  // ----- quick match auto start -----
  maybeAutoStart() {
    if (!this.quick || this.state !== 'lobby') return;
    if (this.connected.length >= MIN_PLAYERS && !this.autoStart) {
      const at = Date.now() + this.opts.quickStartMs;
      this.autoStart = { at, timer: setTimeout(() => this.runAutoStart(), this.opts.quickStartMs) };
      this.broadcastRoom();
    }
  }

  cancelAutoStart() {
    if (!this.autoStart) return;
    clearTimeout(this.autoStart.timer);
    this.autoStart = null;
  }

  runAutoStart() {
    this.autoStart = null;
    if (this.state === 'lobby' && this.connected.length >= MIN_PLAYERS) this.begin();
    else this.broadcastRoom();
  }

  // ----- lobby -----
  updateSettings(byId, s) {
    if (byId !== this.hostId || this.state !== 'lobby' || this.quick) return;
    if (ROUND_CHOICES.includes(Number(s.rounds))) this.settings.rounds = Number(s.rounds);
    if (typeof s.daily === 'boolean') this.settings.daily = s.daily;
    this.broadcastRoom();
  }

  start(byId) {
    if (byId !== this.hostId) return;
    if (this.state !== 'lobby' && this.state !== 'finished') return;
    if (this.connected.length < MIN_PLAYERS) {
      this.player(byId)?.client.send({ t: 'error', msg: `Need at least ${MIN_PLAYERS} players to launch.` });
      return;
    }
    this.begin();
  }

  begin() {
    this.cancelAutoStart();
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

  // ----- rounds -----
  nextRound() {
    this.clearTimer();
    if (this.roundNo >= this.plan.length) return this.finish();
    if (this.connected.length < MIN_PLAYERS) return this.abort();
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
      participants: new Set(this.connected.map((p) => p.id)),
      answers: new Map(), // playerId -> { text, answer, corrected, at }
      attempts: new Map(), // playerId -> invalid tries
    };
    this.broadcastRoom();
    this.broadcast({ t: 'countdown', n: this.roundNo, total: this.plan.length, ms: this.opts.countdownMs });
    this.timer = setTimeout(() => this.beginAnswering(), this.opts.countdownMs);
  }

  roundMsg(durationMs, resumed = false) {
    return {
      t: 'round',
      n: this.roundNo,
      total: this.plan.length,
      prompt: this.round.prompt,
      daily: this.round.daily,
      durationMs,
      fullMs: this.opts.roundMs,
      resumed,
      locked: [...this.round.answers.keys()],
    };
  }

  beginAnswering() {
    this.state = 'playing';
    this.round.startedAt = Date.now();
    // Anyone who joined during the countdown plays this round too.
    for (const p of this.connected) this.round.participants.add(p.id);
    this.broadcastRoom();
    this.broadcast(this.roundMsg(this.opts.roundMs));
    this.timer = setTimeout(() => this.reveal(), this.opts.roundMs + this.opts.latencyGraceMs);
  }

  canAnswer(byId) {
    return this.state === 'playing' && this.round.participants.has(byId) && !this.round.answers.has(byId);
  }

  typing(byId) {
    if (!this.canAnswer(byId)) return;
    this.broadcast({ t: 'status', id: byId, status: 'typing' }, byId);
  }

  answer(byId, text) {
    if (!this.canAnswer(byId)) return;
    const p = this.player(byId);
    const clean = String(text || '').trim().slice(0, 60);
    if (!clean) return;
    const tries = this.round.attempts.get(byId) || 0;
    if (tries >= this.opts.maxAttempts) {
      p.client.send({ t: 'invalid', text: clean, reason: 'Too many tries this round.' });
      return;
    }
    const result = check(INDEX_BY_ID.get(this.round.categoryId), clean);
    if (result.status !== 'exact' && result.status !== 'corrected') {
      // Not accepted: tell the player right away so they can try again.
      this.round.attempts.set(byId, tries + 1);
      p.client.send({ t: 'invalid', text: clean, suggestions: result.suggestions || [] });
      return;
    }
    this.round.answers.set(byId, {
      text: clean,
      answer: result.answer,
      corrected: result.status === 'corrected',
      at: Date.now(),
    });
    p.client.send({ t: 'locked', text: clean, answer: result.answer, corrected: result.status === 'corrected' });
    this.broadcast({ t: 'status', id: byId, status: 'locked' }, byId);
    this.maybeEndRound();
  }

  maybeEndRound() {
    if (this.state !== 'playing') return;
    const waiting = this.connected.filter((p) => this.round.participants.has(p.id) && !this.round.answers.has(p.id));
    if (!waiting.length) this.reveal();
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
      if (!this.round.participants.has(p.id)) continue;
      const a = this.round.answers.get(p.id);
      const r = {
        id: p.id, name: p.name, text: a ? a.text : null, answer: null, valid: false, corrected: false,
        rarityPts: 0, speedPts: 0, points: 0, oneIn: null, timeMs: null,
      };
      if (a) {
        const entry = ix.answers.find((x) => x.name === a.answer);
        const share = answerShare(entry.rank, ix.answers.length, stats.count(categoryId, a.answer), total);
        r.timeMs = a.at - startedAt;
        r.answer = a.answer;
        r.valid = true;
        r.corrected = a.corrected;
        r.oneIn = Math.max(1, Math.round(1 / share));
        r.rarityPts = rarityPoints(share);
        r.speedPts = speedPoints(this.opts.roundMs - r.timeMs, this.opts.roundMs);
        r.points = r.rarityPts + r.speedPts;
        toRecord.push(a.answer);
      }
      p.score += r.points;
      results.push(r);
    }
    for (const c of toRecord) stats.record(categoryId, c);
    results.sort((x, y) => y.points - x.points || (x.timeMs ?? 1e9) - (y.timeMs ?? 1e9));

    const summary = { n: this.roundNo, prompt: this.round.prompt, daily: this.round.daily, results };
    this.history.push(summary);
    this.broadcastRoom();
    this.broadcast({
      t: 'reveal',
      ...summary,
      total: this.plan.length,
      last: this.roundNo >= this.plan.length,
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
    this.player(byId).wantsNext = true;
    const waiting = this.connected.filter((p) => !p.wantsNext).length;
    this.broadcast({ t: 'ready', id: byId, waiting });
    if (!waiting) this.nextRound();
  }

  standings() {
    return [...this.players]
      .sort((a, b) => b.score - a.score)
      .map((p) => ({ id: p.id, name: p.name, score: p.score }));
  }

  finish() {
    this.clearTimer();
    this.state = 'finished';
    this.round = null;
    const standings = this.standings();
    const top = standings.length ? standings[0].score : 0;
    const winners = standings.filter((p) => p.score === top && top > 0).map((p) => p.id);
    this.broadcastRoom();
    this.broadcast({ t: 'gameOver', winners, players: standings, history: this.history });
  }

  // Not enough players left to keep going.
  abort() {
    this.clearTimer();
    this.state = 'lobby';
    this.round = null;
    this.roundNo = 0;
    this.plan = [];
    for (const p of this.players) p.score = 0;
    this.broadcast({ t: 'notice', msg: 'Not enough players left, back to the lobby.' });
    this.broadcastRoom();
    this.maybeAutoStart();
  }

  rematch(byId) {
    if (this.state !== 'finished') return;
    this.player(byId).wantsRematch = true;
    this.broadcastRoom();
    this.checkRematch();
  }

  checkRematch() {
    if (this.state !== 'finished') return;
    const c = this.connected;
    if (c.length >= MIN_PLAYERS && c.every((p) => p.wantsRematch)) this.begin();
  }

  // ----- connections -----
  disconnect(byId) {
    const p = this.player(byId);
    if (!p) return;
    p.connected = false;
    if (this.state === 'lobby' || this.state === 'finished') {
      this.removePlayer(byId);
      return;
    }
    this.broadcast({ t: 'dropped', id: byId, name: p.name, ms: this.opts.reconnectMs });
    this.broadcastRoom();
    this.maybeEndRound();
    if (this.state === 'reveal' && this.connected.every((x) => x.wantsNext)) this.nextRound();
    p.dropTimer = setTimeout(() => this.removePlayer(byId), this.opts.reconnectMs);
  }

  reconnect(client, token) {
    const p = this.players.find((x) => x.token === token);
    if (!p || p.connected) return false;
    clearTimeout(p.dropTimer);
    p.dropTimer = null;
    p.client = client;
    p.connected = true;
    client.id = p.id; // keep the original id so scores/answers line up
    client.roomCode = this.code;
    client.send({ t: 'joined', code: this.code, you: p.id, token: p.token, quick: this.quick, resumed: true });
    this.broadcast({ t: 'back', id: p.id, name: p.name }, p.id);
    this.broadcastRoom();
    if (this.state === 'playing') {
      if (this.round.participants.has(p.id)) {
        const left = this.opts.roundMs - (Date.now() - this.round.startedAt);
        client.send(this.roundMsg(Math.max(0, left), true));
        const a = this.round.answers.get(p.id);
        if (a) client.send({ t: 'locked', text: a.text, answer: a.answer, corrected: a.corrected });
      } else {
        client.send({ t: 'spectate', n: this.roundNo, total: this.plan.length });
      }
    } else if (this.inMatch) {
      client.send({ t: 'spectate', n: this.roundNo, total: this.plan.length });
    }
    return true;
  }

  removePlayer(byId) {
    const p = this.player(byId);
    if (!p) return;
    if (p.dropTimer) clearTimeout(p.dropTimer);
    this.players = this.players.filter((x) => x.id !== byId);
    if (this.hostId === byId) this.hostId = this.players.find((x) => x.connected)?.id || this.players[0]?.id || null;
    if (!this.players.length) {
      this.clearTimer();
      this.cancelAutoStart();
      this.server.rooms.delete(this.code);
      return;
    }
    this.broadcast({ t: 'left', id: byId, name: p.name });
    if (this.connected.length < MIN_PLAYERS) this.cancelAutoStart();
    if (this.inMatch && this.connected.length < MIN_PLAYERS) return this.abort();
    this.broadcastRoom();
    this.maybeEndRound();
    if (this.state === 'reveal' && this.connected.every((x) => x.wantsNext)) this.nextRound();
    this.checkRematch();
  }
}

class GameServer {
  constructor(stats, opts = {}) {
    this.stats = stats;
    this.opts = { ...DEFAULTS, ...opts };
    this.rooms = new Map();
  }

  roomOf(client) {
    return client.roomCode ? this.rooms.get(client.roomCode) : null;
  }

  createRoom(options) {
    let code;
    do code = makeCode();
    while (this.rooms.has(code));
    const room = new Room(this, code, options);
    this.rooms.set(code, room);
    return room;
  }

  // An open quick-match room that hasn't started yet, if any.
  openQuickRoom() {
    for (const r of this.rooms.values()) if (r.quick && r.state === 'lobby' && !r.isFull()) return r;
    return null;
  }

  handle(client, msg) {
    if (!msg || typeof msg !== 'object') return;
    const room = this.roomOf(client);
    switch (msg.t) {
      case 'create': {
        if (room) return;
        this.createRoom().addPlayer(client, msg.name);
        break;
      }
      case 'join': {
        if (room) return;
        const code = String(msg.code || '').toUpperCase().trim();
        const target = this.rooms.get(code);
        if (!target) return client.send({ t: 'error', msg: 'No room with that code.' });
        if (msg.token && target.reconnect(client, msg.token)) return;
        if (target.isFull()) return client.send({ t: 'error', msg: 'That room is full.' });
        target.addPlayer(client, msg.name);
        break;
      }
      case 'quick': {
        if (room) return;
        (this.openQuickRoom() || this.createRoom({ quick: true })).addPlayer(client, msg.name);
        break;
      }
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
        break;
      default:
        break;
    }
  }

  disconnect(client) {
    this.roomOf(client)?.disconnect(client.id);
  }
}

module.exports = { GameServer, Room, dailyCategoryId, INDEXES, INDEX_BY_ID, ROUND_CHOICES, MIN_PLAYERS };
