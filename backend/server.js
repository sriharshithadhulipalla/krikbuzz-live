const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const db = require('./db');
const { generateBall, getScorecard } = require('./simulator');
const { signToken, requireAuth, requireAdmin } = require('./auth');
const http = require('http');
const { WebSocketServer } = require('ws');
const { BUCKETS, scoreOverPredictions } = require('./predictions');
const { moderateMessage, generateCommentary, answerMatchQuestion } = require('./ai');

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
    .all(matchId, since)
    .map((b) => ({
      ...b,
      commentary: b.commentary || generateCommentary(b),
    }));
  res.json({ balls });
});

// POST /api/matches/:id/simulate (admin only)
app.post('/api/matches/:id/simulate', requireAuth, requireAdmin, (req, res) => {
  const matchId = req.params.id;
  const match = db.prepare('SELECT id FROM matches WHERE id = ?').get(matchId);
  if (!match) return res.status(404).json({ error: 'Match not found' });

  const ball = generateBall(matchId);
  broadcastBall(matchId, ball);
  if (ball.is_legal && ball.ball_in_over === 6) {
    scoreOverPredictions(matchId, ball.innings, ball.over_num);
  }
  res.status(201).json({
    type: 'ball',
    commentary: ball.commentary || generateCommentary(ball),
    ...ball,
  });
});

// POST /api/matches/:id/predictions
app.post('/api/matches/:id/predictions', requireAuth, (req, res) => {
  const matchId = req.params.id;
  const { innings, over, bucket } = req.body || {};

  if (!innings || over === undefined || !BUCKETS.includes(bucket)) {
    return res.status(400).json({ error: 'innings, over, and valid bucket (0-5, 6-10, 11+) are required' });
  }

  // Lock check: reject if any ball has already been bowled in this over
  const started = db
    .prepare('SELECT id FROM balls WHERE match_id = ? AND innings = ? AND over_num = ? LIMIT 1')
    .get(matchId, innings, over);

  if (started) {
    return res.status(400).json({ error: 'Over has already started; predictions are locked' });
  }

  try {
    const info = db
      .prepare(`
        INSERT INTO predictions (match_id, user_id, innings, over_num, bucket)
        VALUES (?, ?, ?, ?, ?)
      `)
      .run(matchId, req.user.id, innings, over, bucket);

    res.status(201).json({
      id: info.lastInsertRowid,
      match_id: matchId,
      innings,
      over,
      bucket,
    });
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return res.status(409).json({ error: 'You already submitted a prediction for this over' });
    }
    res.status(500).json({ error: 'Failed to save prediction' });
  }
});

// GET /api/matches/:id/leaderboard
app.get('/api/matches/:id/leaderboard', (req, res) => {
  const matchId = req.params.id;
  const leaderboard = db
    .prepare(`
      SELECT u.id AS user_id, u.name,
             COALESCE(SUM(p.points_awarded), 0) AS total_points,
             COUNT(p.id) AS predictions_made
      FROM users u
      LEFT JOIN predictions p ON p.user_id = u.id AND p.match_id = ?
      GROUP BY u.id
      ORDER BY total_points DESC, u.name ASC
    `)
    .all(matchId);

  res.json({ leaderboard });
});

// Simple in-memory rate limiter for chat: 5 messages per 10 seconds per user
const chatRateLimit = new Map();

function checkChatRateLimit(userId) {
  const now = Date.now();
  const windowMs = 10_000;
  const maxMsgs = 5;
  const timestamps = (chatRateLimit.get(userId) || []).filter((t) => now - t < windowMs);
  if (timestamps.length >= maxMsgs) return false;
  timestamps.push(now);
  chatRateLimit.set(userId, timestamps);
  return true;
}

// GET /api/matches/:id/chat
app.get('/api/matches/:id/chat', (req, res) => {
  const matchId = req.params.id;
  const messages = db
    .prepare('SELECT * FROM chat_messages WHERE match_id = ? ORDER BY id DESC LIMIT 50')
    .all(matchId)
    .reverse();
  res.json({ messages });
});

// POST /api/matches/:id/chat (rate-limited + AI moderation returning HTTP 422)
app.post('/api/matches/:id/chat', requireAuth, async (req, res) => {
  const matchId = req.params.id;
  const { text } = req.body || {};

  if (!text || !text.trim()) {
    return res.status(400).json({ error: 'Message text is required' });
  }

  if (!checkChatRateLimit(req.user.id)) {
    return res.status(429).json({ error: 'Slow down! Too many messages.' });
  }

  const mod = await moderateMessage(text.trim());
  if (mod.flagged) {
    return res.status(422).json({ error: mod.reason });
  }

  const cleanText = text.trim().slice(0, 300);
  const info = db
    .prepare('INSERT INTO chat_messages (match_id, user_id, user_name, text) VALUES (?, ?, ?, ?)')
    .run(matchId, req.user.id, req.user.name, cleanText);

  const message = db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(info.lastInsertRowid);

  // Broadcast to live WebSocket room
  const clients = rooms.get(matchId);
  if (clients) {
    const payload = JSON.stringify({ type: 'chat', ...message });
    for (const ws of clients) {
      if (ws.readyState === ws.OPEN) ws.send(payload);
    }
  }

  res.status(201).json({ message });
});

// POST /api/matches/:id/ask (grounded strictly in SQLite data)
app.post('/api/matches/:id/ask', (req, res) => {
  const matchId = req.params.id;
  const { question } = req.body || {};
  if (!question || !question.trim()) {
    return res.status(400).json({ error: 'question is required' });
  }
  const answer = answerMatchQuestion(matchId, question);
  res.json({ answer });
});

// --- WebSocket Hub ---
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

// Map of matchId -> Set of connected WebSocket clients
const rooms = new Map();

function broadcastBall(matchId, ball) {
  const clients = rooms.get(matchId);
  if (!clients) return;
  const payload = JSON.stringify({
    type: 'ball',
    commentary: ball.commentary || generateCommentary(ball),
    ...ball,
  });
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
    ws.send(
      JSON.stringify({
        type: 'ball',
        commentary: ball.commentary || generateCommentary(ball),
        ...ball,
      })
    );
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
    if (ball.is_legal && ball.ball_in_over === 6) {
      scoreOverPredictions('demo', ball.innings, ball.over_num);
    }
    console.log(`[DEMO] seq=${ball.seq} ${ball.over_num}.${ball.ball_in_over} runs=${ball.runs} wkt=${ball.is_wicket}`);
  } catch (err) {
    console.error('Simulator error:', err.message);
  }
}, 3000);

const PORT = process.env.PORT || 5000;
server.listen(PORT, () => {
  console.log(`Server + WebSocket running on http://localhost:${PORT}`);
});