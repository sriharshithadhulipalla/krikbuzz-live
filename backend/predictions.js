const db = require('./db');

const BUCKETS = ['0-5', '6-10', '11+'];

function getBucketForRuns(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

function calculatePoints(predicted, actual) {
  if (predicted === actual) return 10;
  const diff = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(actual));
  if (diff === 1) return 3;
  return 0;
}

// Score all unscored predictions for a completed over
function scoreOverPredictions(matchId, innings, overNum) {
  const balls = db
    .prepare('SELECT runs, is_legal FROM balls WHERE match_id = ? AND innings = ? AND over_num = ?')
    .all(matchId, innings, overNum);

  const legalCount = balls.filter((b) => b.is_legal).length;
  if (legalCount < 6) return; // Over not finished yet

  const totalRuns = balls.reduce((sum, b) => sum + b.runs, 0);
  const actualBucket = getBucketForRuns(totalRuns);

  const unscored = db
    .prepare(`
      SELECT id, bucket FROM predictions
      WHERE match_id = ? AND innings = ? AND over_num = ? AND points_awarded IS NULL
    `)
    .all(matchId, innings, overNum);

  const update = db.prepare('UPDATE predictions SET points_awarded = ? WHERE id = ?');
  for (const p of unscored) {
    const pts = calculatePoints(p.bucket, actualBucket);
    update.run(pts, p.id);
  }
}

module.exports = { BUCKETS, getBucketForRuns, calculatePoints, scoreOverPredictions };