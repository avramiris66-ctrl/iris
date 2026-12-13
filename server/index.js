import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server as SocketServer } from 'socket.io';
import { createApi } from './api.js';
import { openDatabase } from './db.js';
import { advanceMatch, getSnapshot } from './engine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

/**
 * Boots the arena: database, HTTP API, WebSocket fan-out and the autonomous
 * simulation loop. The loop is what keeps hydration, hunger, energy and
 * bleeding running while players' phones are closed - it never depends on a
 * connected client.
 */
export async function startServer(options = {}) {
  const port = options.port ?? (Number(process.env.PORT) || 3000);
  const dbFile = options.dbFile ?? process.env.DATABASE_FILE ?? path.join(ROOT, 'data', 'arena.db');
  const organizerPasscode = options.organizerPasscode ?? (process.env.ORGANIZER_PASSCODE || 'iris-arena');

  const db = await openDatabase(dbFile);
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const server = http.createServer(app);
  const io = new SocketServer(server, {
    cors: { origin: true, credentials: true },
    pingInterval: 20000,
    pingTimeout: 25000,
  });

  const broadcast = (matchId) => {
    const snapshot = getSnapshot(db, matchId);
    if (!snapshot) return;
    io.to(`match:${matchId}`).emit('match:state', snapshot);
  };

  io.on('connection', (socket) => {
    socket.on('subscribe', (matchId) => {
      if (typeof matchId !== 'string' || !matchId) return;
      if (socket.data.matchId && socket.data.matchId !== matchId) {
        socket.leave(`match:${socket.data.matchId}`);
      }
      socket.data.matchId = matchId;
      socket.join(`match:${matchId}`);
      const snapshot = getSnapshot(db, matchId);
      if (snapshot) socket.emit('match:state', snapshot);
    });
    socket.on('unsubscribe', () => {
      if (socket.data.matchId) socket.leave(`match:${socket.data.matchId}`);
      socket.data.matchId = null;
    });
  });

  app.use('/api', createApi({ db, organizerPasscode, broadcast }));

  const dist = path.join(ROOT, 'dist');
  if (fs.existsSync(dist)) {
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
  }
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) return next();
    const indexFile = path.join(dist, 'index.html');
    if (fs.existsSync(indexFile)) return res.sendFile(indexFile);
    return res.status(503).send('Client build missing. Run `npm run build`.');
  });

  // ------------------------------------------------------------ simulation
  const tickTimer = setInterval(() => {
    const running = db.all("SELECT id FROM matches WHERE status = 'running'");
    for (const row of running) {
      try {
        const result = advanceMatch(db, row.id, Date.now());
        if (result) broadcast(row.id);
      } catch (error) {
        console.error('[arena] tick failed for', row.id, error);
      }
    }
  }, 1000);
  if (typeof tickTimer.unref === 'function') tickTimer.unref();

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '0.0.0.0', resolve);
  });

  const actualPort = server.address().port;
  console.log(`[arena] THE ARENA by Iris listening on 0.0.0.0:${actualPort}`);
  if (db.persistent) console.log(`[arena] database: ${db.file}`);

  const close = async () => {
    clearInterval(tickTimer);
    await new Promise((resolve) => io.close(resolve));
    await new Promise((resolve) => server.close(resolve));
    db.close();
  };

  return { app, server, io, db, port: actualPort, broadcast, close };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const instance = await startServer();
  const shutdown = async (signal) => {
    console.log(`[arena] ${signal} received, shutting down`);
    try {
      await instance.close();
    } finally {
      process.exit(0);
    }
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}
