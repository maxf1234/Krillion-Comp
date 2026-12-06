// Nebulous web client.
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const state = {
    ws: null,
    me: null,
    room: null,
    retry: 0,
    roundEnd: 0,
    roundTotal: 25000,
    raf: 0,
    lastTyping: 0,
    locked: false,
    playing: false, // taking part in the current round
    statuses: new Map(), // playerId -> 'typing' | 'locked'
    idleTimers: new Map(),
    autoTimer: 0,
    lobbyTimer: 0,
    clockSkew: 0,
    gameOverSeen: false,
  };

  // ---------- screens ----------
  let current = 'home';
  function show(name) {
    current = name;
    document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === 'screen-' + name));
    if (name !== 'round') cancelAnimationFrame(state.raf);
  }

  let toastTimer = 0;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.add('hidden'), 3200);
  }

  // ---------- connection ----------
  function connect() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    state.ws = ws;
    ws.onopen = () => {
      state.retry = 0;
      $('conn').classList.add('hidden');
      // Resume a seat after a refresh or dropped connection.
      const saved = JSON.parse(sessionStorage.getItem('nebulous-seat') || 'null');
      if (saved) send({ t: 'join', code: saved.code, token: saved.token, name: myName() });
    };
    ws.onmessage = (e) => onMessage(JSON.parse(e.data));
    ws.onclose = () => {
      $('conn').classList.remove('hidden');
      const delay = Math.min(8000, 500 * 2 ** state.retry++);
      setTimeout(connect, delay);
    };
  }

  function send(msg) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) state.ws.send(JSON.stringify(msg));
    else toast('Not connected yet, one moment…');
  }

  function myName() {
    const n = $('name').value.trim();
    if (n) localStorage.setItem('nebulous-name', n);
    return n || 'Stargazer';
  }

  const nameOf = (id) => state.room?.players.find((p) => p.id === id)?.name || 'Someone';

  // ---------- message handling ----------
  function onMessage(m) {
    switch (m.t) {
      case 'joined':
        state.me = m.you;
        state.gameOverSeen = false;
        sessionStorage.setItem('nebulous-seat', JSON.stringify({ code: m.code, token: m.token }));
        history.replaceState(null, '', m.quick ? '/' : '/r/' + m.code);
        break;
      case 'room':
        state.room = m;
        state.clockSkew = m.serverNow - Date.now();
        if (m.state === 'lobby' || (m.state === 'finished' && !state.gameOverSeen)) renderLobby();
        if (current === 'over') renderOverVotes();
        renderScores();
        renderCrewFeed();
        break;
      case 'spectate':
        state.playing = false;
        show('round');
        $('screen-round').classList.add('watching');
        $('spectate-msg').classList.remove('hidden');
        $('rd-label').textContent = `Round ${m.n} of ${m.total}`;
        $('rd-prompt').textContent = 'Match in progress…';
        $('answer-form').classList.add('hidden');
        $('feedback').classList.add('hidden');
        $('locked-msg').classList.add('hidden');
        break;
      case 'countdown':
        startCountdown(m);
        break;
      case 'round':
        startRound(m);
        break;
      case 'locked':
        lockIn(m);
        break;
      case 'invalid':
        showInvalid(m);
        break;
      case 'status':
        setStatus(m.id, m.status);
        break;
      case 'reveal':
        // Let the supernova finish exploding before flipping the cards.
        if ($('nova').classList.contains('exploded') && current === 'round') setTimeout(() => renderReveal(m), 1100);
        else renderReveal(m);
        break;
      case 'ready':
        if (m.id !== state.me && $('btn-next').disabled) {
          $('rv-auto').textContent = m.waiting ? `Waiting for ${m.waiting} more player${m.waiting > 1 ? 's' : ''}…` : '';
        }
        break;
      case 'gameOver':
        renderGameOver(m);
        break;
      case 'dropped':
        toast(`${m.name} lost signal. Holding their seat…`);
        break;
      case 'back':
        toast(`${m.name} is back!`);
        break;
      case 'left':
        if (m.id !== state.me) toast(`${m.name} left.`);
        break;
      case 'notice':
        toast(m.msg);
        break;
      case 'error':
        toast(m.msg);
        if (/No room|full/.test(m.msg)) {
          sessionStorage.removeItem('nebulous-seat');
          if (location.pathname !== '/') history.replaceState(null, '', '/');
          show('home');
        }
        break;
    }
  }

  // ---------- home ----------
  function initHome() {
    $('name').value = localStorage.getItem('nebulous-name') || '';
    const fromLink = location.pathname.match(/^\/r\/([A-Za-z]{4})/);
    if (fromLink && !sessionStorage.getItem('nebulous-seat')) {
      $('join-code').value = fromLink[1].toUpperCase();
      $('btn-join').classList.add('primary');
      $('name').focus();
    }
    $('btn-quick').onclick = () => send({ t: 'quick', name: myName() });
    $('btn-create').onclick = () => send({ t: 'create', name: myName() });
    const join = () => {
      const code = $('join-code').value.trim().toUpperCase();
      if (code.length !== 4) return toast('Room codes are 4 letters.');
      send({ t: 'join', code, name: myName() });
    };
    $('btn-join').onclick = join;
    $('join-code').addEventListener('keydown', (e) => e.key === 'Enter' && join());
    $('btn-cancel-queue').onclick = leave;

    fetch('/api/daily').then((r) => r.json()).then((d) => ($('daily-prompt').textContent = `“${d.prompt}”`)).catch(() => {});
  }

  // ---------- lobby ----------
  function renderLobby() {
    const r = state.room;
    const isHost = r.host === state.me;
    const connected = r.players.filter((p) => p.connected);

    // Quick match rooms with nobody else yet look like a search screen.
    if (r.quick && connected.length < r.minPlayers && r.state === 'lobby') {
      show('queue');
      return;
    }
    show('lobby');
    $('lobby-title').innerHTML = r.quick ? 'Quick match' : `Room <span class="code">${esc(r.code)}</span>`;
    $('share-box').classList.toggle('hidden', r.quick);
    $('share-link').value = `${location.origin}/r/${r.code}`;

    const cap = r.maxPlayers ? ` / ${r.maxPlayers}` : '';
    $('crew-count').textContent = `${r.players.length}${cap} player${r.players.length === 1 ? '' : 's'} aboard`;
    $('crew').innerHTML =
      r.players
        .map((p) => {
          const tags = [p.id === state.me ? 'You' : '', p.id === r.host && !r.quick ? 'Host' : '', r.state === 'finished' && p.rematch ? 'Ready' : '']
            .filter(Boolean)
            .join(' · ');
          return `<div class="member ${p.id === state.me ? 'me' : ''} ${p.connected ? '' : 'off'}"><span class="avatar" style="--h:${hue(p.id)}">${esc(p.name[0] || '?').toUpperCase()}</span><span class="nm">${esc(p.name)}</span><span class="tag">${tags}</span></div>`;
        })
        .join('') + (r.quick ? '' : '<div class="member empty"><span class="avatar">+</span><span class="nm">Invite more</span><span class="tag">No player limit</span></div>');

    const seg = $('seg-rounds');
    seg.innerHTML = '';
    for (const n of r.roundChoices) {
      const b = document.createElement('button');
      b.className = 'btn small' + (n === r.settings.rounds ? ' on' : '');
      b.textContent = n;
      b.onclick = () => send({ t: 'settings', rounds: n });
      seg.appendChild(b);
    }
    $('opt-daily').checked = r.settings.daily;
    $('settings').classList.toggle('hidden', r.quick);
    $('settings').classList.toggle('readonly', !isHost);

    const finished = r.state === 'finished';
    const me = r.players.find((p) => p.id === state.me);
    $('btn-start').classList.toggle('hidden', !isHost || r.quick);
    $('btn-start').disabled = connected.length < r.minPlayers;
    $('btn-ready-next').classList.toggle('hidden', !finished || !me || me.rematch);

    clearInterval(state.lobbyTimer);
    const wait = $('lobby-wait');
    if (r.autoStartAt) {
      const tick = () => {
        const s = Math.max(0, Math.ceil((r.autoStartAt - (Date.now() + state.clockSkew)) / 1000));
        wait.textContent = `Launching in ${s}s… more players can still join!`;
      };
      tick();
      state.lobbyTimer = setInterval(tick, 250);
    } else if (connected.length < r.minPlayers) {
      wait.textContent = r.quick ? 'Waiting for players…' : 'Share the code or link. You need at least 2 players, and any number more can join.';
    } else if (finished) {
      wait.textContent = 'The next game launches when everyone is ready.';
    } else {
      wait.textContent = isHost ? '' : 'Waiting for the host to launch…';
    }
  }

  function hue(id) {
    let h = 0;
    for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) % 360;
    return h;
  }

  function initLobby() {
    $('opt-daily').onchange = (e) => send({ t: 'settings', daily: e.target.checked });
    $('btn-start').onclick = () => send({ t: 'start' });
    $('btn-ready-next').onclick = () => send({ t: 'rematch' });
    $('btn-copy').onclick = async () => {
      try {
        await navigator.clipboard.writeText($('share-link').value);
        $('btn-copy').textContent = 'Copied!';
        setTimeout(() => ($('btn-copy').textContent = 'Copy link'), 1500);
      } catch {
        $('share-link').select();
      }
    };
    $('btn-leave').onclick = leave;
  }

  function leave() {
    send({ t: 'leave' });
    sessionStorage.removeItem('nebulous-seat');
    clearInterval(state.lobbyTimer);
    state.room = null;
    history.replaceState(null, '', '/');
    show('home');
  }

  // ---------- scores ----------
  function renderScores() {
    const r = state.room;
    if (!r) return;
    const sorted = [...r.players].sort((a, b) => b.score - a.score);
    const myRank = sorted.findIndex((p) => p.id === state.me);
    // Show the top 3, plus you if you're further down.
    const shown = sorted.slice(0, 3);
    if (myRank >= 3) shown.push(sorted[myRank]);
    const html = shown
      .map((p) => {
        const rank = sorted.indexOf(p) + 1;
        return `<div class="sc ${p.id === state.me ? 'me' : ''}"><span class="nm">#${rank} ${esc(p.name)}${p.connected ? '' : ' (offline)'}</span><span class="pts">${p.score}</span></div>`;
      })
      .join('');
    $('scorebar').innerHTML = html;
    $('scorebar-r').innerHTML = html;
  }

  // ---------- countdown ----------
  function startCountdown(m) {
    show('countdown');
    clearInterval(state.autoTimer);
    clearInterval(state.lobbyTimer);
    state.gameOverSeen = false;
    $('cd-round').textContent = `Round ${m.n} of ${m.total}`;
    let left = Math.round(m.ms / 1000);
    const num = $('cd-num');
    const tick = () => {
      num.textContent = left;
      num.style.animation = 'none';
      void num.offsetWidth;
      num.style.animation = '';
    };
    tick();
    const iv = setInterval(() => {
      left -= 1;
      if (left <= 0) return clearInterval(iv);
      tick();
    }, 1000);
  }

  // ---------- round ----------
  const rays = [];
  function buildRays() {
    const g = $('nova-rays');
    for (let i = 0; i < 16; i++) {
      const l = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      l.setAttribute('stroke-linecap', 'round');
      g.appendChild(l);
      rays.push({ el: l, a: (i / 16) * Math.PI * 2, j: Math.random() });
    }
  }

  const lerp = (a, b, t) => a + (b - a) * t;
  function mix(c1, c2, t) {
    const p = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
    const [a, b] = [p(c1), p(c2)];
    return '#' + a.map((v, i) => Math.round(lerp(v, b[i], t)).toString(16).padStart(2, '0')).join('');
  }

  function drawNova(frac, now) {
    // frac: 0 at start -> 1 at supernova
    const core = $('nova-core');
    const pulseSpeed = lerp(2, 14, frac * frac);
    const pulse = Math.sin((now / 1000) * pulseSpeed) * lerp(1, 5, frac);
    const r = lerp(34, 78, frac * frac) + pulse;
    core.setAttribute('r', r.toFixed(1));
    const mid = frac < 0.5 ? mix('#fff3b0', '#ffb347', frac * 2) : mix('#ffb347', '#ff3d3d', (frac - 0.5) * 2);
    const edge = frac < 0.5 ? mix('#ffb347', '#ff6a2b', frac * 2) : mix('#ff6a2b', '#b3122e', (frac - 0.5) * 2);
    $('g-mid').setAttribute('stop-color', mid);
    $('g-edge').setAttribute('stop-color', edge);
    for (const ray of rays) {
      const len = r + 6 + lerp(6, 26, frac) * (0.6 + 0.4 * Math.sin(now / 180 + ray.j * 10));
      ray.el.setAttribute('x1', (Math.cos(ray.a) * (r - 4)).toFixed(1));
      ray.el.setAttribute('y1', (Math.sin(ray.a) * (r - 4)).toFixed(1));
      ray.el.setAttribute('x2', (Math.cos(ray.a) * len).toFixed(1));
      ray.el.setAttribute('y2', (Math.sin(ray.a) * len).toFixed(1));
      ray.el.setAttribute('stroke', edge);
      ray.el.setAttribute('stroke-width', lerp(1.5, 4, frac).toFixed(1));
      ray.el.setAttribute('opacity', lerp(0.35, 0.9, frac).toFixed(2));
    }
  }

  function startRound(m) {
    show('round');
    state.locked = false;
    state.playing = true;
    state.roundEnd = performance.now() + m.durationMs;
    state.roundTotal = m.fullMs || m.durationMs;
    state.statuses = new Map((m.locked || []).map((id) => [id, 'locked']));
    $('spectate-msg').classList.add('hidden');
    $('screen-round').classList.remove('watching');
    $('rd-label').textContent = `Round ${m.n} of ${m.total}`;
    $('rd-daily').classList.toggle('hidden', !m.daily);
    $('rd-prompt').textContent = m.prompt;
    $('answer-form').classList.remove('hidden');
    $('feedback').classList.add('hidden');
    $('locked-msg').classList.add('hidden');
    $('locked-msg').classList.remove('missed');
    $('answer').value = '';
    $('answer').disabled = false;
    $('btn-answer').disabled = false;
    $('nova').classList.remove('exploded', 'critical');
    renderCrewFeed();
    setTimeout(() => $('answer').focus(), 30);

    cancelAnimationFrame(state.raf);
    const loop = (now) => {
      const left = Math.max(0, state.roundEnd - now);
      const frac = 1 - left / state.roundTotal;
      drawNova(Math.min(1, frac), now);
      $('nova-time').textContent = Math.ceil(left / 1000);
      $('nova').classList.toggle('critical', left < 5000 && left > 0);
      if (left <= 0) return explode();
      state.raf = requestAnimationFrame(loop);
    };
    state.raf = requestAnimationFrame(loop);
  }

  function explode() {
    const nova = $('nova');
    nova.classList.remove('critical');
    nova.classList.add('exploded');
    $('nova-time').textContent = '💥';
    document.body.classList.remove('flash');
    void document.body.offsetWidth;
    document.body.classList.add('flash');
    $('answer').disabled = true;
    $('btn-answer').disabled = true;
    if (!state.locked && state.playing) {
      $('feedback').classList.add('hidden');
      $('locked-msg').textContent = 'Supernova! Time is up.';
      $('locked-msg').classList.add('missed');
      $('locked-msg').classList.remove('hidden');
      $('answer-form').classList.add('hidden');
    }
  }

  function lockIn(m) {
    state.locked = true;
    $('answer-form').classList.add('hidden');
    $('feedback').classList.add('hidden');
    const corrected = m.corrected ? `<span class="fix">autocorrected from “${esc(m.text)}”</span>` : '';
    $('locked-msg').innerHTML = `🔒 Locked in: <strong>${esc(m.answer)}</strong>${corrected}`;
    $('locked-msg').classList.remove('hidden');
  }

  function showInvalid(m) {
    const fb = $('feedback');
    let html;
    if (m.reason) {
      html = esc(m.reason);
    } else if (m.suggestions?.length) {
      html = `“${esc(m.text)}” isn't on our star charts. Did you mean ` +
        m.suggestions.map((s) => `<button type="button" class="chip" data-s="${esc(s)}">${esc(s)}</button>`).join(' ') + '?';
    } else {
      html = `❌ “${esc(m.text)}” isn't a valid answer. Try again!`;
    }
    fb.innerHTML = html;
    fb.classList.remove('hidden');
    const input = $('answer');
    input.classList.remove('shake');
    void input.offsetWidth;
    input.classList.add('shake');
    input.select();
  }

  function setStatus(id, status) {
    state.statuses.set(id, status);
    clearTimeout(state.idleTimers.get(id));
    if (status === 'typing') {
      state.idleTimers.set(id, setTimeout(() => {
        if (state.statuses.get(id) === 'typing') {
          state.statuses.delete(id);
          renderCrewFeed();
        }
      }, 2500));
    }
    renderCrewFeed();
  }

  // Everyone else's live status: a star per player that lights up.
  function renderCrewFeed() {
    const r = state.room;
    if (!r) return;
    const others = r.players.filter((p) => p.id !== state.me && p.playing);
    const lockedCount = others.filter((p) => state.statuses.get(p.id) === 'locked').length;
    $('crew-feed').innerHTML =
      `<div class="feed-sum">${lockedCount} of ${others.length} locked in</div>` +
      others
        .map((p) => {
          const st = p.connected ? state.statuses.get(p.id) || 'idle' : 'off';
          const label = { typing: 'transmitting…', locked: 'locked in ⭐', idle: 'scanning…', off: 'lost signal' }[st];
          return `<span class="pill ${st}"><span class="opp-star ${st}"></span>${esc(p.name)} <em>${label}</em></span>`;
        })
        .join('');
  }

  function initRound() {
    buildRays();
    $('answer-form').onsubmit = (e) => {
      e.preventDefault();
      const text = $('answer').value.trim();
      if (!text || state.locked) return;
      send({ t: 'answer', text });
    };
    $('feedback').addEventListener('click', (e) => {
      const chip = e.target.closest('.chip');
      if (chip && !state.locked) send({ t: 'answer', text: chip.dataset.s });
    });
    $('answer').addEventListener('input', () => {
      const now = Date.now();
      if (now - state.lastTyping > 1200) {
        state.lastTyping = now;
        send({ t: 'typing' });
      }
    });
  }

  // ---------- reveal ----------
  function tier(oneIn) {
    if (oneIn >= 300) return ['Distant galaxy', '#ff8bf0'];
    if (oneIn >= 100) return ['Nebula', '#8b7bff'];
    if (oneIn >= 30) return ['Comet', '#5fe1ff'];
    if (oneIn >= 10) return ['Moon', '#cfd3ff'];
    return ['Stardust', '#9aa0d0'];
  }

  function renderReveal(m) {
    show('reveal');
    $('rv-label').textContent = `Round ${m.n} of ${m.total}` + (m.daily ? ' · 📡 Daily Transmission' : '');
    $('rv-prompt').textContent = m.prompt;
    $('rv-results').innerHTML = m.results
      .map((r, i) => {
        const mine = r.id === state.me;
        const who = mine ? 'You' : esc(r.name);
        const medal = r.points > 0 ? ['🥇', '🥈', '🥉'][i] || `#${i + 1}` : '–';
        if (!r.valid) {
          return `<div class="res invalid ${mine ? 'me' : ''}" style="--d:${i * 0.07}s"><span class="rk">${medal}</span>
            <div class="mid"><span class="who">${who}</span><span class="ans">No answer</span><span class="sub">Lost in the void</span></div>
            <span class="tot">0</span></div>`;
        }
        const [label, color] = tier(r.oneIn);
        const typed = r.corrected ? `<span class="sub">typed “${esc(r.text)}”</span>` : '';
        return `<div class="res ${mine ? 'me' : ''}" style="--d:${i * 0.07}s"><span class="rk">${medal}</span>
          <div class="mid"><span class="who">${who} · ${(r.timeMs / 1000).toFixed(1)}s</span>
          <span class="ans">${esc(r.answer)}</span>${typed}
          <span class="sub"><span style="color:${color}">✦ ${label}</span> · about 1 in ${r.oneIn} · rarity +${r.rarityPts} · speed +${r.speedPts}</span></div>
          <span class="tot">+${r.points}</span></div>`;
      })
      .join('');
    $('rv-common').innerHTML = m.common.map((c) => `<li>${esc(c.name)} <span>${c.pct}%</span></li>`).join('');
    $('rv-gems').innerHTML = m.gems.map((g) => `<li>${esc(g)}</li>`).join('');

    const btn = $('btn-next');
    btn.disabled = false;
    btn.textContent = m.last ? 'See results' : 'Next round';
    let left = Math.round(m.revealMs / 1000);
    clearInterval(state.autoTimer);
    const label = () => ($('rv-auto').textContent = `Continuing automatically in ${left}s`);
    label();
    state.autoTimer = setInterval(() => {
      left -= 1;
      if (left <= 0) return clearInterval(state.autoTimer);
      if (!btn.disabled) label();
    }, 1000);
  }

  function initReveal() {
    $('btn-next').onclick = () => {
      $('btn-next').disabled = true;
      $('rv-auto').textContent = 'Waiting for the others…';
      send({ t: 'next' });
    };
  }

  // ---------- game over ----------
  function renderGameOver(m) {
    state.gameOverSeen = true;
    show('over');
    clearInterval(state.autoTimer);
    const won = m.winners.includes(state.me);
    $('ov-title').textContent = !m.winners.length
      ? '🌑 Nobody scored… the void wins.'
      : won
        ? m.winners.length > 1 ? '🌗 You tied for the galaxy!' : '🌟 You win the galaxy!'
        : `🏆 ${m.winners.map(nameOfStanding(m)).join(' & ')} wins!`;
    let rank = 0;
    let prev = null;
    $('ov-standings').innerHTML = m.players
      .map((p, i) => {
        if (p.score !== prev) rank = i + 1;
        prev = p.score;
        const medal = ['🥇', '🥈', '🥉'][rank - 1] || `#${rank}`;
        return `<li class="${p.id === state.me ? 'me' : ''} ${m.winners.includes(p.id) ? 'win' : ''}"><span class="rk">${medal}</span><span class="nm">${p.id === state.me ? 'You' : esc(p.name)}</span><span class="pts">${p.score}</span></li>`;
      })
      .join('');
    $('ov-recap').innerHTML =
      '<tr><th>Prompt</th><th>Your answer</th><th></th><th>Best answer</th></tr>' +
      m.history
        .map((h) => {
          const a = h.results.find((r) => r.id === state.me);
          const best = h.results[0];
          const mine = a ? (a.valid ? esc(a.answer) : '<span class="bad">—</span>') : '<span class="bad">(joined later)</span>';
          const top = best && best.valid ? `${esc(best.answer)} <span class="muted">(${best.id === state.me ? 'you' : esc(best.name)})</span>` : '—';
          return `<tr><td>${esc(h.prompt)}</td><td>${mine}</td><td class="n">${a?.points ?? 0}</td><td>${top}</td></tr>`;
        })
        .join('');
    $('btn-rematch').disabled = false;
    renderOverVotes();
  }

  const nameOfStanding = (m) => (id) => esc(m.players.find((p) => p.id === id)?.name || nameOf(id));

  function renderOverVotes() {
    const r = state.room;
    if (!r || r.state !== 'finished') return;
    const connected = r.players.filter((p) => p.connected);
    const ready = connected.filter((p) => p.rematch).length;
    const me = r.players.find((p) => p.id === state.me);
    $('btn-rematch').disabled = !!me?.rematch;
    $('ov-rematch').textContent = ready ? `${ready} of ${connected.length} ready to play again` : '';
  }

  function initOver() {
    $('btn-rematch').onclick = () => {
      $('btn-rematch').disabled = true;
      send({ t: 'rematch' });
    };
    $('btn-home').onclick = leave;
  }

  // ---------- starfield ----------
  function initStars() {
    const c = $('stars');
    const ctx = c.getContext('2d');
    let stars = [];
    const resize = () => {
      c.width = innerWidth * devicePixelRatio;
      c.height = innerHeight * devicePixelRatio;
      stars = Array.from({ length: Math.round((innerWidth * innerHeight) / 4000) }, () => ({
        x: Math.random() * c.width,
        y: Math.random() * c.height,
        r: Math.random() * 1.4 * devicePixelRatio + 0.2,
        s: Math.random() * 0.15 + 0.02,
        p: Math.random() * Math.PI * 2,
      }));
    };
    resize();
    addEventListener('resize', resize);
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const draw = (t) => {
      ctx.clearRect(0, 0, c.width, c.height);
      for (const s of stars) {
        if (!reduce) s.y += s.s;
        if (s.y > c.height) s.y = 0;
        ctx.globalAlpha = 0.5 + 0.5 * Math.sin(t / 900 + s.p);
        ctx.fillStyle = '#fff';
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
      requestAnimationFrame(draw);
    };
    requestAnimationFrame(draw);
  }

  initStars();
  initHome();
  initLobby();
  initRound();
  initReveal();
  initOver();
  connect();
})();
