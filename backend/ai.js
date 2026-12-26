const db = require('./db');

const BANNED_WORDS = ['idiot', 'stupid', 'fuck', 'shit', 'bitch', 'asshole', 'bastard', 'hate', 'kill yourself', 'abuse'];

// 1. AI Moderation (returns { flagged: boolean, reason?: string })
async function moderateMessage(text) {
  const lower = text.toLowerCase();
  const hit = BANNED_WORDS.find((w) => lower.includes(w));
  if (hit) {
    return { flagged: true, reason: 'Message blocked by moderation policy (abusive language).' };
  }
  return { flagged: false };
}

// 2. Non-blocking 1-line Ball Commentary (grounded ONLY in ball data)
function generateCommentary(ball) {
  if (ball.is_wicket) {
    return `WICKET! ${ball.batsman} is out off ${ball.bowler}'s delivery at ${ball.over_num}.${ball.ball_in_over}!`;
  }
  if (ball.extra_type) {
    return `Extra (${ball.extra_type}) from ${ball.bowler}—${ball.runs} run${ball.runs === 1 ? '' : 's'} added.`;
  }
  if (ball.runs === 6) {
    return `SIX! ${ball.batsman} launches ${ball.bowler} over the ropes!`;
  }
  if (ball.runs === 4) {
    return `FOUR! Crisp shot by ${ball.batsman} off ${ball.bowler}.`;
  }
  if (ball.runs === 0) {
    return `Dot ball. Tight bowling from ${ball.bowler} to ${ball.batsman}.`;
  }
  return `${ball.batsman} picks up ${ball.runs} run${ball.runs === 1 ? '' : 's'} off ${ball.bowler}.`;
}

// 3. Grounded "Ask the match" Q&A (strictly from SQLite, never invents stats)
function answerMatchQuestion(matchId, question) {
  const q = (question || '').toLowerCase().trim();
  if (!q) return 'Please ask a question about the match.';

  const balls = db.prepare('SELECT * FROM balls WHERE match_id = ? ORDER BY seq ASC').all(matchId);
  if (balls.length === 0) {
    return 'No deliveries have been bowled in this match yet, so I cannot answer that from stored data.';
  }

  const totalRuns = balls.reduce((sum, b) => sum + (b.runs || 0), 0);
  const wickets = balls.filter((b) => b.is_wicket).length;
  const legalBalls = balls.filter((b) => b.is_legal).length;
  const oversStr = `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
  const runRate = legalBalls > 0 ? ((totalRuns * 6) / legalBalls).toFixed(2) : '0.00';

  // Top scorer
  if (q.includes('top scorer') || q.includes('most runs') || q.includes('highest')) {
    const byBatsman = {};
    for (const b of balls) {
      if (!b.batsman) continue;
      byBatsman[b.batsman] = (byBatsman[b.batsman] || 0) + (b.runs || 0);
    }
    const sorted = Object.entries(byBatsman).sort((a, b) => b[1] - a[1]);
    if (sorted.length === 0) return 'No batsman scoring data is available yet.';
    const [topName, topRuns] = sorted[0];
    return `Based on stored match data, ${topName} is the top scorer with ${topRuns} runs.`;
  }

  // Wickets / top bowler
  if (q.includes('wicket') || q.includes('bowler')) {
    const byBowler = {};
    for (const b of balls) {
      if (b.is_wicket && b.bowler) {
        byBowler[b.bowler] = (byBowler[b.bowler] || 0) + 1;
      }
    }
    const sorted = Object.entries(byBowler).sort((a, b) => b[1] - a[1]);
    if (q.includes('top bowler') || q.includes('most wicket')) {
      if (sorted.length === 0) return 'No wickets have fallen yet in the stored match data.';
      return `Based on stored match data, ${sorted[0][0]} has taken the most wickets (${sorted[0][1]}).`;
    }
    return `Total wickets fallen so far: ${wickets}.`;
  }

  // Run rate / overs / score
  if (q.includes('run rate') || q.includes('crr')) {
    return `The current run rate is ${runRate} (${totalRuns}/${wickets} in ${oversStr} overs).`;
  }
  if (q.includes('score') || q.includes('over')) {
    return `The current score is ${totalRuns}/${wickets} in ${oversStr} overs (Run Rate: ${runRate}).`;
  }

  // Refusal guardrail for unanswerable questions
  return 'I can only answer questions using stored match data (score, overs, run rate, wickets, top scorer, or top bowler). I do not have data to answer that.';
}

module.exports = { moderateMessage, generateCommentary, answerMatchQuestion };