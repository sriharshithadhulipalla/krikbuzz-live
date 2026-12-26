const db = require('./db');

const BATSMEN = ['R. Sharma', 'S. Gill', 'V. Kohli', 'S. Iyer', 'K.L. Rahul', 'H. Pandya'];
const BOWLERS = ['M. Starc', 'P. Cummins', 'J. Hazlewood', 'A. Zampa'];

// Helper: pick a random item
function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

// Generate and save one ball for a match
function generateBall(matchId) {
  const last = db
    .prepare('SELECT * FROM balls WHERE match_id = ? ORDER BY seq DESC LIMIT 1')
    .get(matchId);

  let seq = last ? last.seq + 1 : 1;
  let innings = last ? last.innings : 1;
  let overNum = last ? last.over_num : 0;
  let ballInOver = last ? last.ball_in_over : 0;

  // Determine delivery outcome (runs, wicket, or extra)
  const roll = Math.random();
  let runs = 0;
  let isWicket = 0;
  let isLegal = 1;
  let extraType = null;

  if (roll < 0.06) {
    isWicket = 1;
  } else if (roll < 0.12) {
    runs = 1;
    isLegal = 0;
    extraType = Math.random() < 0.5 ? 'wide' : 'noball';
  } else if (roll < 0.35) {
    runs = 0;
  } else if (roll < 0.65) {
    runs = 1;
  } else if (roll < 0.78) {
    runs = 2;
  } else if (roll < 0.90) {
    runs = 4;
  } else {
    runs = 6;
  }

  // Advance legal ball counter (6 legal balls = 1 over)
  if (isLegal) {
    if (ballInOver >= 6) {
      overNum += 1;
      ballInOver = 1;
    } else {
      ballInOver += 1;
    }
  }

  // Loop match after 20 overs so demo is always live
  if (overNum >= 20) {
    innings = innings === 1 ? 2 : 1;
    overNum = 0;
    ballInOver = 1;
  }

  const batsman = pick(BATSMEN);
  const bowler = pick(BOWLERS);

  const info = db
    .prepare(`
      INSERT INTO balls (
        match_id, seq, innings, over_num, ball_in_over,
        runs, is_wicket, is_legal, extra_type, batsman, bowler
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(matchId, seq, innings, overNum, ballInOver, runs, isWicket, isLegal, extraType, batsman, bowler);

  return db.prepare('SELECT * FROM balls WHERE id = ?').get(info.lastInsertRowid);
}

// Compute live scorecard from stored balls
function getScorecard(matchId) {
  const balls = db
    .prepare('SELECT * FROM balls WHERE match_id = ? ORDER BY seq ASC')
    .all(matchId);

  let totalRuns = 0;
  let wickets = 0;
  let legalBalls = 0;

  for (const b of balls) {
    totalRuns += b.runs;
    wickets += b.is_wicket;
    if (b.is_legal) legalBalls += 1;
  }

  const completedOvers = Math.floor(legalBalls / 6);
  const remainingBalls = legalBalls % 6;
  const oversStr = `${completedOvers}.${remainingBalls}`;
  const runRate = legalBalls > 0 ? ((totalRuns / legalBalls) * 6).toFixed(2) : '0.00';

  return {
    runs: totalRuns,
    wickets,
    legalBalls,
    overs: oversStr,
    runRate,
    lastSeq: balls.length > 0 ? balls[balls.length - 1].seq : 0,
  };
}

module.exports = { generateBall, getScorecard };