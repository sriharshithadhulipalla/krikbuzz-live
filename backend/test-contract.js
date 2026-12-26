const API = process.env.API_URL || 'http://localhost:5000';

async function run() {
  console.log(`Testing contract against ${API}...\n`);

  const health = await fetch(`${API}/api/health`).then((r) => r.json());
  console.log('1. GET /api/health:', health);
  if (health.status !== 'ok') throw new Error('Health check failed');

  const matches = await fetch(`${API}/api/matches`).then((r) => r.json());
  console.log('2. GET /api/matches count:', matches.matches?.length);

  const balls = await fetch(`${API}/api/matches/demo/balls?since=0`).then((r) => r.json());
  console.log('3. GET /api/matches/demo/balls?since=0 count:', balls.balls?.length);

  const ask = await fetch(`${API}/api/matches/demo/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'What is the current run rate?' }),
  }).then((r) => r.json());
  console.log('4. POST /api/matches/demo/ask:', ask);

  const simRes = await fetch(`${API}/api/matches/demo/simulate`, { method: 'POST' });
  console.log('5. POST /api/matches/demo/simulate (no auth) status:', simRes.status);

  console.log('\nAll contract checks completed!');
}

run().catch((err) => {
  console.error('Contract test failed:', err.message);
  process.exit(1);
});