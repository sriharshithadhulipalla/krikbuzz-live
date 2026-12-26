const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const db = require('./db');
const { generateBall, getScorecard } = require('./simulator');
const { signToken, requireAuth, requireAdmin } = require('./auth');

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

// Start always-live demo match simulator (1 ball every 3 seconds)
setInterval(() => {
  try {
    const ball = generateBall('demo');
    console.log(`[DEMO] seq=${ball.seq} ${ball.over_num}.${ball.ball_in_over} runs=${ball.runs} wkt=${ball.is_wicket}`);
  } catch (err) {
    console.error('Simulator error:', err.message);
  }
}, 3000);
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});