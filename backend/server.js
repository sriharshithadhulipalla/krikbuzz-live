const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const db = require('./db');
const { generateBall, getScorecard } = require('./simulator');
const { signToken, requireAuth, requireAdmin } = require('./auth');
const http = require('http');
const { WebSocketServer } = require('ws');
const app = express();
app.use(cors());
app.use(express.json());

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

// Signup
app.post('/api/auth/signup', (req, res) => {
  const { name, email, password } = req.body || {};
  if (!name || !email || !password) {
    return res.status(400).json({ error: 'name, email, and password are required' });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail);
  if (existing) {
    return res.status(409).json({ error: 'Email already registered' });
  }

  const passwordHash = bcrypt.hashSync(password, 10);
  const result = db
    .prepare('INSERT INTO users (name, email, password_hash, role) VALUES (?, ?, ?, ?)')
    .run(name.trim(), normalizedEmail, passwordHash, 'fan');

  const user = { id: result.lastInsertRowid, name: name.trim(), email: normalizedEmail, role: 'fan' };
  const token = signToken(user);
  res.status(201).json({ token, user });
});

// Login
app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: 'email and password are required' });
  }

  const normalizedEmail = email.trim().toLowerCase();
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(normalizedEmail);
  if (!row || !bcrypt.compareSync(password, row.password_hash)) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  const user = { id: row.id, name: row.name, email: row.email, role: row.role };
  const token = signToken(user);
  res.json({ token, user });
});
// GET /api/matches
app.get('/api/matches', (req, res) => {
  const matches = db.prepare('SELECT * FROM matches').all();
  const enriched = matches.map((m) => ({
    ...m,
    scorecard: getScorecard(m.id),
  }));
  res.json({ matches: enriched });
});

// GET /api/matches/:id/balls?since=<seq>
app.get('/api/matches/:id/balls', (req, res) => {
  const matchId = req.params.id;
  const since = parseInt(req.query.since, 10) || 0;
  const balls = db
    .prepare('SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC')
    .all(matchId, since);
  res.json({ balls });
});

// POST /api/matches/:id/simulate (admin only)
app.post('/api/matches/:id/simulate', requireAuth, requireAdmin, (req, res) => {
  const matchId = req.params.id;
  const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(matchId);
  if (!match) return res.status(404).json({ error: 'Match not found' });

  const ball = generateBall(matchId);
  res.status(201).json({ type: 'ball', ...ball });
});

// --- WebSocket Hub ---
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

// Map of matchId -> Set of connected WebSocket clients
const rooms = new Map();

function broadcastBall(matchId, ball) {
  const clients = rooms.get(matchId);
  if (!clients) return;
  const payload = JSON.stringify({ type: 'ball', ...ball });
  for (const ws of clients) {
    if (ws.readyState === ws.OPEN) {
      ws.send(payload);
    }
  }
}

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const matchId = url.searchParams.get('matchId') || 'demo';
  const since = parseInt(url.searchParams.get('since'), 10) || 0;

  // 1. Replay missed balls in order before live ones
  const missedBalls = db
    .prepare('SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC')
    .all(matchId, since);

  for (const ball of missedBalls) {
    ws.send(JSON.stringify({ type: 'ball', ...ball }));
  }

  // 2. Join live room for this match
  if (!rooms.has(matchId)) {
    rooms.set(matchId, new Set());
  }
  rooms.get(matchId).add(ws);

  ws.on('close', () => {
    const clients = rooms.get(matchId);
    if (clients) clients.delete(ws);
  });
});

// Start always-live demo match simulator (1 ball every 3 seconds)
setInterval(() => {
  try {
    const ball = generateBall('demo');
    broadcastBall('demo', ball);
    console.log(`[DEMO] seq=${ball.seq} ${ball.over_num}.${ball.ball_in_over} runs=${ball.runs} wkt=${ball.is_wicket}`);
  } catch (err) {
    console.error('Simulator error:', err.message);
  }
}, 3000);

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`Server + WebSocket running on http://localhost:${PORT}`);
});