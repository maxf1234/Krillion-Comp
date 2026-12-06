// Nebulous server: serves the web client and runs games over WebSockets.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const { GameServer, dailyCategoryId, INDEX_BY_ID } = require('./game');
const { AnswerStats } = require('./stats');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
};

function serveStatic(req, res) {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/healthz') {
    res.writeHead(200, { 'content-type': 'text/plain' });
    return res.end('ok');
  }
  if (url.pathname === '/api/daily') {
    const ix = INDEX_BY_ID.get(dailyCategoryId());
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ prompt: ix.prompt }));
  }
  // Room links like /r/ABCD load the app, which reads the code from the URL.
  let file = url.pathname === '/' || url.pathname.startsWith('/r/') ? '/index.html' : url.pathname;
  const full = path.normalize(path.join(PUBLIC_DIR, file));
  if (!full.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end();
  }
  fs.readFile(full, (err, data) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, {
      'content-type': TYPES[path.extname(full)] || 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(data);
  });
}

function createServer({ statsFile, gameOpts } = {}) {
  const stats = new AnswerStats(statsFile);
  const game = new GameServer(stats, gameOpts);
  const server = http.createServer(serveStatic);
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });

  wss.on('connection', (ws) => {
    const client = {
      id: crypto.randomBytes(6).toString('hex'),
      roomCode: null,
      send(msg) {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
      },
    };
    ws.isAlive = true;
    ws.on('pong', () => (ws.isAlive = true));
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      game.handle(client, msg);
    });
    ws.on('close', () => game.disconnect(client));
  });

  // Drop dead connections so seats free up.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 15000);
  heartbeat.unref();
  server.on('close', () => {
    clearInterval(heartbeat);
    stats.flush();
  });

  return { server, game, stats, wss };
}

if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const statsFile = process.env.STATS_FILE || path.join(__dirname, '..', 'data', 'stats.json');
  // Optional safety cap on players per room; unset or 0 means no limit.
  const maxPlayers = Number(process.env.MAX_PLAYERS) || 0;
  const { server, stats } = createServer({ statsFile, gameOpts: { maxPlayers } });
  server.listen(port, () => console.log(`Nebulous running on http://localhost:${port}`));
  const shutdown = () => {
    stats.flush();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

module.exports = { createServer };
