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
    queued: false,
    roundEnd: 0,
    roundMs: 25000,
    raf: 0,
    lastTyping: 0,
    locked: false,
    autoTimer: 0,
  };

  // ---------- screens ----------
  function show(name) {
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
      state.queued = false;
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

  // ---------- message handling ----------
  function onMessage(m) {
    switch (m.t) {
      case 'joined':
        state.me = m.you;
        sessionStorage.setItem('nebulous-seat', JSON.stringify({ code: m.code, token: m.token }));
        history.replaceState(null, '', '/r/' + m.code);
        break;
      case 'room':
        state.room = m;
        if (m.state === 'lobby') renderLobby();
        renderScores();
        break;
      case 'queued':
        state.queued = true;
        show('queue');
        break;
      case 'unqueued':
        state.queued = false;
        show('home');
        break;
      case 'countdown':
        startCountdown(m);
        break;
      case 'round':
        startRound(m);
        break;
      case 'locked':
        lockIn(m.text);
        break;
      case 'opp':
        setOpp(m.status);
        break;
      case 'reveal':
        // Let the supernova finish exploding before flipping the cards.
        if ($('nova').classList.contains('exploded') && $('screen-round').classList.contains('active')) {
          setTimeout(() => renderReveal(m), 1100);
        } else renderReveal(m);
        break;
      case 'ready':
        if (m.id !== state.me) $('rv-auto').textContent = 'Opponent is ready for the next round.';
        break;
      case 'gameOver':
        renderGameOver(m);
        break;
      case 'rematchVote':
        $('ov-rematch').textContent = m.id === state.me ? 'Waiting for your opponent to accept…' : 'Your opponent wants a rematch!';
        break;
      case 'oppDropped':
        if (m.id !== state.me) toast('Opponent lost signal. Holding their seat…');
        break;
      case 'oppBack':
        if (m.id !== state.me) toast('Opponent is back!');
        break;
      case 'oppLeft':
        toast('Your opponent left the game.');
        break;
      case 'error':
        toast(m.msg);
        if (/No room|full|already started/.test(m.msg)) {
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
    $('btn-cancel-queue').onclick = () => send({ t: 'cancelQuick' });

    fetch('/api/daily').then((r) => r.json()).then((d) => ($('daily-prompt').textContent = `“${d.prompt}”`)).catch(() => {});
  }

  // ---------- lobby ----------
  function renderLobby() {
    const r = state.room;
    show('lobby');
    const isHost = r.host === state.me;
    $('lobby-code').textContent = r.code;
    $('share-link').value = `${location.origin}/r/${r.code}`;
    for (let i = 0; i < 2; i++) {
      const p = r.players[i];
      const el = $('slot-' + i);
      if (p) {
        el.className = 'slot filled';
        el.innerHTML = `<span class="nm">${esc(p.name)}</span><span class="tag">${p.id === state.me ? 'You' : 'Opponent'}${p.id === r.host ? ' · Host' : ''}</span>`;
      } else {
        el.className = 'slot empty';
        el.innerHTML = '<span>Waiting for signal…</span>';
      }
    }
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
    $('settings').classList.toggle('readonly', !isHost);
    $('btn-start').classList.toggle('hidden', !isHost);
    $('btn-start').disabled = r.players.length < 2;
    $('lobby-wait').textContent =
      r.players.length < 2 ? 'Share the code or link with a friend.' : isHost ? '' : 'Waiting for the host to launch…';
  }

  function initLobby() {
    $('opt-daily').onchange = (e) => send({ t: 'settings', daily: e.target.checked });
    $('btn-start').onclick = () => send({ t: 'start' });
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
    state.room = null;
    history.replaceState(null, '', '/');
    show('home');
  }

  // ---------- scores ----------
  function renderScores() {
    const r = state.room;
    if (!r) return;
    const me = r.players.find((p) => p.id === state.me);
    const opp = r.players.find((p) => p.id !== state.me);
    const html = [me, opp]
      .map((p, i) =>
        p
          ? `<div class="sc ${i === 0 ? 'me' : ''}"><span class="nm">${esc(p.name)}${p.connected ? '' : ' (offline)'}</span><span class="pts">${p.score}</span></div>`
          : '<div class="sc"><span class="nm">—</span><span class="pts">0</span></div>'
      )
      .join('');
    $('scorebar').innerHTML = html;
    $('scorebar-r').innerHTML = html;
  }

  // ---------- countdown ----------
  function startCountdown(m) {
    show('countdown');
    clearInterval(state.autoTimer);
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
    state.roundMs = m.durationMs;
    state.roundEnd = performance.now() + m.durationMs;
    // On a resumed round, the star starts part-way through its life.
    state.roundTotal = m.resumed ? 25000 : m.durationMs;
    $('rd-label').textContent = `Round ${m.n} of ${m.total}`;
    $('rd-daily').classList.toggle('hidden', !m.daily);
    $('rd-prompt').textContent = m.prompt;
    $('answer-form').classList.remove('hidden');
    $('locked-msg').classList.add('hidden');
    $('locked-msg').classList.remove('missed');
    $('answer').value = '';
    $('answer').disabled = false;
    $('btn-answer').disabled = false;
    $('nova').classList.remove('exploded', 'critical');
    setOpp('idle');
    setTimeout(() => $('answer').focus(), 30);

    cancelAnimationFrame(state.raf);
    const loop = (now) => {
      const left = Math.max(0, state.roundEnd - now);
      const frac = 1 - left / state.roundTotal;
      drawNova(Math.min(1, frac), now);
      $('nova-time').textContent = Math.ceil(left / 1000);
      $('nova').classList.toggle('critical', left < 5000 && left > 0);
      if (left <= 0) {
        explode();
        return;
      }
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
    if (!state.locked) {
      $('locked-msg').textContent = 'Supernova! Time is up.';
      $('locked-msg').classList.add('missed');
      $('locked-msg').classList.remove('hidden');
      $('answer-form').classList.add('hidden');
    }
  }

  function lockIn(text) {
    state.locked = true;
    $('answer-form').classList.add('hidden');
    $('locked-msg').textContent = `🔒 Locked in: “${text}”`;
    $('locked-msg').classList.remove('hidden');
  }

  function setOpp(status) {
    const star = $('opp-star');
    star.className = 'opp-star' + (status === 'typing' ? ' typing' : status === 'locked' ? ' locked' : '');
    const opp = state.room?.players.find((p) => p.id !== state.me);
    const nm = opp ? esc(opp.name) : 'Opponent';
    $('opp-status').innerHTML =
      status === 'typing' ? `${nm} is transmitting…` : status === 'locked' ? `${nm} has locked in! ⭐` : `${nm} is scanning…`;
    if (status === 'typing') {
      clearTimeout(state.oppIdle);
      state.oppIdle = setTimeout(() => star.classList.contains('typing') && setOpp('idle'), 2500);
    }
  }

  function initRound() {
    buildRays();
    $('answer-form').onsubmit = (e) => {
      e.preventDefault();
      const text = $('answer').value.trim();
      if (!text || state.locked) return;
      send({ t: 'answer', text });
    };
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
    const ordered = [...m.results].sort((a, b) => (a.id === state.me ? -1 : b.id === state.me ? 1 : 0));
    $('rv-cards').innerHTML = ordered
      .map((r) => {
        const mine = r.id === state.me;
        const who = mine ? 'You' : esc(r.name);
        if (!r.text) {
          return `<div class="card invalid ${mine ? 'me' : ''}"><span class="who">${who}</span><span class="ans">No answer</span><span class="typed">Lost in the void</span><span class="tot">0</span></div>`;
        }
        if (!r.valid) {
          return `<div class="card invalid ${mine ? 'me' : ''}"><span class="who">${who}</span><span class="ans">${esc(r.text)}</span><span class="typed">Not a valid answer</span><span class="tot">0</span></div>`;
        }
        const [label, color] = tier(r.oneIn);
        const typed = r.text.toLowerCase() !== r.answer.toLowerCase() ? `<span class="typed">typed “${esc(r.text)}”</span>` : '';
        return `<div class="card ${mine ? 'me' : ''}">
          <span class="who">${who} · ${(r.timeMs / 1000).toFixed(1)}s</span>
          <span class="ans">${esc(r.answer)}</span>${typed}
          <span class="tier" style="color:${color}">✦ ${label}</span>
          <span class="rar">About 1 in ${r.oneIn} would say this</span>
          <span class="brk"><span>Rarity</span><span>+${r.rarityPts}</span></span>
          <span class="brk"><span>Speed</span><span>+${r.speedPts}</span></span>
          <span class="tot">+${r.points}</span>
        </div>`;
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
      $('rv-auto').textContent = 'Waiting for your opponent…';
      send({ t: 'next' });
    };
  }

  // ---------- game over ----------
  function renderGameOver(m) {
    show('over');
    clearInterval(state.autoTimer);
    const me = m.players.find((p) => p.id === state.me);
    const opp = m.players.find((p) => p.id !== state.me);
    $('ov-title').textContent = !m.winner ? '🌗 A cosmic tie!' : m.winner === state.me ? '🌟 You win the galaxy!' : '🌑 Defeated… this time.';
    $('ov-final').innerHTML = [me, opp]
      .filter(Boolean)
      .map((p) => `<div class="f ${m.winner === p.id ? 'win' : ''}"><div class="nm">${p.id === state.me ? 'You' : esc(p.name)}</div><div class="pts">${p.score}</div></div>`)
      .join('');
    const cell = (r) => (r && r.valid ? `${esc(r.answer)}` : `<span class="bad">${esc(r?.text || '—')}</span>`);
    $('ov-recap').innerHTML =
      `<tr><th>Prompt</th><th>You</th><th></th><th>${esc(opp?.name || 'Opponent')}</th><th></th></tr>` +
      m.history
        .map((h) => {
          const a = h.results.find((r) => r.id === state.me);
          const b = h.results.find((r) => r.id !== state.me);
          return `<tr><td>${esc(h.prompt)}</td><td>${cell(a)}</td><td class="n">${a?.points ?? 0}</td><td>${cell(b)}</td><td class="n">${b?.points ?? 0}</td></tr>`;
        })
        .join('');
    $('ov-rematch').textContent = '';
    $('btn-rematch').disabled = false;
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
