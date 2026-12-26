import { useEffect, useRef, useState } from 'react';

const API = import.meta.env.VITE_API_URL || 'http://localhost:5000';
const WS_BASE = import.meta.env.VITE_WS_URL || 'ws://localhost:5000/ws';

export default function App() {
  const [page, setPage] = useState('home'); // home | live | fixtures | fanzone | ranks
  const [match, setMatch] = useState(null);
  const [balls, setBalls] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [chat, setChat] = useState([]);
  const [chatText, setChatText] = useState('');
  const [chatError, setChatError] = useState('');
  const [status, setStatus] = useState('Connecting');

  // Ask the match (M6)
  const [question, setQuestion] = useState('');
  const [askAnswer, setAskAnswer] = useState('');
  const [askLoading, setAskLoading] = useState(false);

  // Track last seq for WebSocket reconnect replay (M3)
  const lastSeqRef = useRef(0);

  // Auth
  const [token, setToken] = useState(() => localStorage.getItem('kb_token') || '');
  const [user, setUser] = useState(() => {
    const saved = localStorage.getItem('kb_user');
    return saved ? JSON.parse(saved) : null;
  });
  const [showAuth, setShowAuth] = useState(false);
  const [authMode, setAuthMode] = useState('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [predMsg, setPredMsg] = useState('');

  const fetchMatchAndLeaderboard = async () => {
    try {
      const [mRes, lRes] = await Promise.all([
        fetch(`${API}/api/matches`),
        fetch(`${API}/api/matches/demo/leaderboard`),
      ]);
      const mData = await mRes.json();
      const lData = await lRes.json();
      const demo = (mData.matches || []).find((m) => m.id === 'demo') || mData.matches?.[0];
      if (demo) setMatch(demo);
      setLeaderboard(lData.leaderboard || []);
    } catch (err) {
      console.error('Fetch error:', err);
    }
  };

  useEffect(() => {
    fetchMatchAndLeaderboard();
    fetch(`${API}/api/matches/demo/chat`)
      .then((r) => r.json())
      .then((d) => setChat(d.messages || []))
      .catch(() => {});

    let ws;
    let reconnectTimer;
    let unmounted = false;

    const connect = () => {
      if (unmounted) return;
      const wsUrl = `${WS_BASE}?matchId=demo&since=${lastSeqRef.current}`;
      ws = new WebSocket(wsUrl);

      ws.onopen = () => setStatus('LIVE');

      ws.onmessage = (event) => {
        const data = JSON.parse(event.data);
        if (data.type === 'ball') {
          if (typeof data.seq === 'number' && data.seq > lastSeqRef.current) {
            lastSeqRef.current = data.seq;
          }
          setBalls((prev) => {
            if (prev.some((b) => b.seq === data.seq)) return prev;
            return [data, ...prev].slice(0, 50);
          });
          fetchMatchAndLeaderboard();
        } else if (data.type === 'chat') {
          setChat((prev) => [...prev.slice(-49), data]);
        }
      };

      ws.onerror = () => setStatus('Offline');
      ws.onclose = () => {
        if (unmounted) return;
        setStatus('Reconnecting');
        reconnectTimer = setTimeout(connect, 2000);
      };
    };

    connect();

    return () => {
      unmounted = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) ws.close();
    };
  }, []);

  const handleAuth = async (e) => {
    e.preventDefault();
    setAuthError('');
    const endpoint = authMode === 'signup' ? '/api/auth/signup' : '/api/auth/login';
    const body = authMode === 'signup' ? { name, email, password } : { email, password };

    try {
      const res = await fetch(`${API}${endpoint}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) {
        setAuthError(data.error || 'Auth failed');
        return;
      }
      setToken(data.token);
      setUser(data.user);
      localStorage.setItem('kb_token', data.token);
      localStorage.setItem('kb_user', JSON.stringify(data.user));
      setShowAuth(false);
      setName('');
      setEmail('');
      setPassword('');
    } catch {
      setAuthError('Server unreachable');
    }
  };

  const logout = () => {
    setToken('');
    setUser(null);
    localStorage.removeItem('kb_token');
    localStorage.removeItem('kb_user');
  };

  const sc = match?.scorecard;
  const latestBall = balls[0];
  const currentOverFromScorecard = sc ? Math.floor(parseFloat(sc.overs) || 0) : 0;
  const nextOver = Math.max(currentOverFromScorecard, latestBall?.over_num ?? 0) + 1;

  // Run rate calculation (overs formatted as "O.B")
  const runRate = (() => {
    if (!sc || !sc.overs) return '0.00';
    const [oStr, bStr = '0'] = String(sc.overs).split('.');
    const legalBalls = (parseInt(oStr, 10) || 0) * 6 + (parseInt(bStr, 10) || 0);
    return legalBalls > 0 ? ((sc.runs * 6) / legalBalls).toFixed(2) : '0.00';
  })();

  const submitPrediction = async (bucket) => {
    if (!token) {
      setShowAuth(true);
      return;
    }
    const currentInnings = latestBall?.innings || 1;
    setPredMsg('Submitting...');
    try {
      const res = await fetch(`${API}/api/matches/demo/predictions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ innings: currentInnings, over: nextOver, bucket }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPredMsg(data.error || 'Prediction failed');
      } else {
        setPredMsg(`Locked in "${bucket}" for Over ${nextOver}`);
        fetchMatchAndLeaderboard();
      }
    } catch {
      setPredMsg('Network error');
    }
  };

  const sendChat = async (e) => {
    e.preventDefault();
    setChatError('');
    if (!token) {
      setShowAuth(true);
      return;
    }
    if (!chatText.trim()) return;
    try {
      const res = await fetch(`${API}/api/matches/demo/chat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ text: chatText }),
      });
      const data = await res.json();
      if (!res.ok) {
        setChatError(data.error || 'Could not send message');
      } else {
        setChatText('');
      }
    } catch {
      setChatError('Network error sending message');
    }
  };

  const askMatch = async (e) => {
    e.preventDefault();
    if (!question.trim()) return;
    setAskLoading(true);
    setAskAnswer('');
    try {
      const res = await fetch(`${API}/api/matches/demo/ask`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question }),
      });
      const data = await res.json();
      setAskAnswer(res.ok ? data.answer : data.error || 'Could not get an answer');
    } catch {
      setAskAnswer('Network error reaching the match assistant.');
    } finally {
      setAskLoading(false);
    }
  };

  const navigate = (target) => {
    setPage(target);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const ballClass = (b) => (b.is_wicket ? 'wicket' : b.runs === 6 ? 'six' : b.runs >= 4 ? 'four' : '');

  const upcomingMatches = [
    { a: 'IND', b: 'ENG', title: '1st T20I', time: 'Tomorrow, 7:00 PM IST', venue: 'Wankhede Stadium' },
    { a: 'AUS', b: 'SA', title: '2nd ODI', time: 'Dec 28, 2:00 PM IST', venue: 'MCG, Melbourne' },
    { a: 'NZ', b: 'PAK', title: '3rd T20I', time: 'Dec 30, 1:30 PM IST', venue: 'Eden Park' },
  ];

  return (
    <div>
      {/* Top Navbar */}
      <nav className="navbar">
        <div className="brand" onClick={() => navigate('home')}>
          <span style={{ fontSize: 24 }}>🏏</span>
          <div className="brand-logo">KRIK<span>BUZZ</span></div>
        </div>

        <div className="nav-links">
          <button className={`nav-link ${page === 'home' ? 'active' : ''}`} onClick={() => navigate('home')}>Home</button>
          <button className={`nav-link ${page === 'live' ? 'active' : ''}`} onClick={() => navigate('live')}>Live Match</button>
          <button className={`nav-link ${page === 'fixtures' ? 'active' : ''}`} onClick={() => navigate('fixtures')}>Fixtures</button>
          <button className={`nav-link ${page === 'fanzone' ? 'active' : ''}`} onClick={() => navigate('fanzone')}>Fan Zone</button>
          <button className={`nav-link ${page === 'ranks' ? 'active' : ''}`} onClick={() => navigate('ranks')}>Leaderboard</button>
        </div>

        <div className="nav-actions">
          {user ? (
            <>
              <span style={{ fontSize: 13, color: '#cbd5e1' }}>Hi, <strong>{user.name}</strong></span>
              <button className="btn btn-danger" onClick={logout}>Logout</button>
            </>
          ) : (
            <button className="btn btn-blue" onClick={() => setShowAuth(true)}>Join / Login</button>
          )}
        </div>
      </nav>

      {/* PAGE: HOME */}
      {page === 'home' && (
        <>
          <section className="hero">
            <div className="container hero-grid">
              <div>
                <div className="hero-kicker">
                  <span className="live-dot" />
                  {status === 'LIVE' ? 'Live Match Broadcast' : status}
                </div>
                <h1 className="hero-title">
                  Live For <span>Cricket</span>
                </h1>
                <p className="hero-sub">
                  Real-time ball-by-ball commentary, instant over predictions, live fan chat, and AI match Q&A—all in one place.
                </p>
                <div className="hero-ctas">
                  <button className="btn btn-blue" onClick={() => navigate('live')}>Watch Live Match</button>
                  <button className="btn btn-outline" onClick={() => navigate('fanzone')}>Enter Fan Zone</button>
                </div>
              </div>

              <div className="hero-visual">
                <span className="live-badge"><span className="live-dot" /> {status}</span>
                <h3 style={{ marginTop: 14, fontSize: 20, textTransform: 'uppercase' }}>
                  {match ? `${match.team_a || 'India'} vs ${match.team_b || 'Australia'}` : 'India vs Australia'}
                </h3>
                <div className="vs-score" style={{ color: '#38bdf8' }}>
                  {sc ? `${sc.runs}/${sc.wickets}` : '0/0'}
                </div>
                <p style={{ fontSize: 13, color: '#94a3b8', marginBottom: 18 }}>
                  {sc ? `${sc.overs} Overs • CRR ${runRate}` : 'Connecting to feed...'}
                </p>
                <button className="btn btn-blue" style={{ width: '100%' }} onClick={() => navigate('live')}>
                  Open Live Scorecard →
                </button>
              </div>
            </div>
          </section>

          <section className="section">
            <div className="container">
              <div className="section-header">
                <h2 className="section-title">Match <span>Spotlight</span></h2>
                <p className="section-sub">Click the card to jump straight into live ball-by-ball action</p>
              </div>

              <div className="spotlight-card" onClick={() => navigate('live')}>
                <div>
                  <div className="team-code">IND</div>
                  <div className="team-name">{match?.team_a || 'India'}</div>
                </div>
                <div>
                  <span className="live-badge"><span className="live-dot" /> In Progress</span>
                  <div className="vs-score">{sc ? `${sc.runs}/${sc.wickets}` : '0/0'}</div>
                  <div style={{ fontSize: 13, color: '#94a3b8' }}>Overs: {sc ? sc.overs : '0.0'} • CRR: {runRate}</div>
                </div>
                <div>
                  <div className="team-code" style={{ borderColor: '#f59e0b' }}>AUS</div>
                  <div className="team-name">{match?.team_b || 'Australia'}</div>
                </div>
              </div>
            </div>
          </section>

          <section className="section" style={{ paddingTop: 0 }}>
            <div className="container">
              <div className="section-header">
                <h2 className="section-title">Upcoming <span>Matches</span></h2>
              </div>
              <div className="cards-grid">
                {upcomingMatches.map((m, i) => (
                  <div className="match-card" key={i}>
                    <div className="match-card-meta" style={{ color: '#38bdf8', fontWeight: 700 }}>{m.title}</div>
                    <div className="match-card-teams">
                      <span>{m.a}</span>
                      <span style={{ color: '#64748b', fontSize: 12 }}>VS</span>
                      <span>{m.b}</span>
                    </div>
                    <div className="match-card-meta">{m.time} • {m.venue}</div>
                    <button className="btn btn-outline" onClick={() => navigate('fixtures')}>Match Details</button>
                  </div>
                ))}
              </div>
            </div>
          </section>

          <div className="container">
            <div className="fanzone-banner">
              <div>
                <h2 style={{ fontSize: 28, fontWeight: 900, textTransform: 'uppercase' }}>Join The Fan Zone</h2>
                <p style={{ color: '#bae6fd', marginTop: 6 }}>Predict over runs, chat live with fans, and climb the Krikbuzz leaderboard.</p>
              </div>
              <button className="btn btn-blue" style={{ background: 'white', color: '#0c4a6e' }} onClick={() => navigate('fanzone')}>
                Play & Chat Now
              </button>
            </div>
          </div>
        </>
      )}

      {/* PAGE: LIVE MATCH */}
      {page === 'live' && (
        <div className="container page-shell">
          <div className="live-grid">
            <div className="panel">
              <div className="panel-header">
                <span>Live Ball-by-Ball Commentary</span>
                <span className="live-badge">
                  <span className="live-dot" />
                  {sc ? `${sc.runs}/${sc.wickets} (${sc.overs}) • CRR ${runRate}` : status}
                </span>
              </div>
              <div className="panel-body" style={{ maxHeight: 580, overflowY: 'auto' }}>
                {balls.length === 0 && (
                  <p style={{ color: '#94a3b8', fontSize: 14 }}>Waiting for the next delivery...</p>
                )}
                {balls.map((b) => (
                  <div key={b.seq} className={`ball-row ${ballClass(b)}`} style={{ flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <div>
                        <strong style={{ color: '#38bdf8', marginRight: 10 }}>{b.over_num}.{b.ball_in_over}</strong>
                        <strong>{b.batsman}</strong> <span style={{ color: '#94a3b8', fontSize: 12 }}>({b.bowler})</span>
                      </div>
                      <strong style={{ fontSize: 15 }}>
                        {b.is_wicket ? 'WICKET' : b.extra_type ? `${b.runs} (${b.extra_type})` : `${b.runs} run${b.runs === 1 ? '' : 's'}`}
                      </strong>
                    </div>
                    {b.commentary && (
                      <div style={{ fontSize: 12, color: '#cbd5e1' }}>{b.commentary}</div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
              {/* Ask the match (M6b) */}
              <div className="panel">
                <div className="panel-header">Ask The Match (AI)</div>
                <div className="panel-body">
                  <form onSubmit={askMatch} style={{ display: 'flex', gap: 8 }}>
                    <input
                      className="input"
                      placeholder='e.g. "Who is the top scorer?"'
                      value={question}
                      onChange={(e) => setQuestion(e.target.value)}
                      aria-label="Ask a question about the match"
                    />
                    <button type="submit" className="btn btn-blue" disabled={askLoading}>
                      {askLoading ? '...' : 'Ask'}
                    </button>
                  </form>
                  {askAnswer && (
                    <div style={{ fontSize: 13, color: '#e2e8f0', background: '#13203b', padding: '10px 12px', borderRadius: 8, borderLeft: '3px solid #38bdf8' }}>
                      {askAnswer}
                    </div>
                  )}
                </div>
              </div>

              <div className="panel">
                <div className="panel-header">Predict Over {nextOver}</div>
                <div className="panel-body">
                  <p style={{ fontSize: 13, color: '#94a3b8' }}>Pick total runs scored in Over {nextOver}:</p>
                  <div className="bucket-grid">
                    {['0-5', '6-10', '11+'].map((bucket) => (
                      <button key={bucket} className="bucket-btn" onClick={() => submitPrediction(bucket)}>
                        {bucket} runs
                      </button>
                    ))}
                  </div>
                  {predMsg && <p style={{ fontSize: 12, color: '#38bdf8' }}>{predMsg}</p>}
                </div>
              </div>

              <div className="panel">
                <div className="panel-header">Top Fans</div>
                <div className="panel-body">
                  {leaderboard.slice(0, 5).map((u, idx) => (
                    <div key={u.user_id} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid #1e293b', fontSize: 14 }}>
                      <span><strong>#{idx + 1}</strong> {u.name}</span>
                      <strong style={{ color: '#38bdf8' }}>{u.total_points} pts</strong>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* PAGE: FIXTURES */}
      {page === 'fixtures' && (
        <div className="container page-shell">
          <div className="section-header" style={{ textAlign: 'left' }}>
            <h2 className="section-title">Match <span>Fixtures</span></h2>
            <p className="section-sub">Current live match and upcoming schedule</p>
          </div>
          <div className="cards-grid">
            <div className="match-card" style={{ borderColor: '#38bdf8' }}>
              <div className="match-card-meta"><span className="live-badge"><span className="live-dot" /> LIVE NOW</span></div>
              <div className="match-card-teams">
                <span>{match?.team_a || 'IND'}</span>
                <span style={{ color: '#38bdf8' }}>{sc ? `${sc.runs}/${sc.wickets}` : '0/0'}</span>
                <span>{match?.team_b || 'AUS'}</span>
              </div>
              <div className="match-card-meta">{sc ? `${sc.overs} Overs • CRR ${runRate}` : 'In progress'}</div>
              <button className="btn btn-blue" onClick={() => navigate('live')}>Watch Live</button>
            </div>
            {upcomingMatches.map((m, i) => (
              <div className="match-card" key={i}>
                <div className="match-card-meta" style={{ color: '#38bdf8', fontWeight: 700 }}>{m.title}</div>
                <div className="match-card-teams">
                  <span>{m.a}</span>
                  <span style={{ color: '#64748b', fontSize: 12 }}>VS</span>
                  <span>{m.b}</span>
                </div>
                <div className="match-card-meta">{m.time} • {m.venue}</div>
                <button className="btn btn-outline" onClick={() => navigate('fanzone')}>Discuss in Fan Zone</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* PAGE: FAN ZONE (CHAT) */}
      {page === 'fanzone' && (
        <div className="container page-shell" style={{ maxWidth: 800 }}>
          <div className="panel">
            <div className="panel-header">
              <span>Live Fan Zone Chat</span>
              <span style={{ fontSize: 12, color: '#38bdf8' }}>{chat.length} messages</span>
            </div>
            <div className="panel-body" style={{ height: 420, overflowY: 'auto' }}>
              {chat.length === 0 && <p style={{ color: '#64748b', fontSize: 14 }}>No messages yet. Start the conversation!</p>}
              {chat.map((m) => (
                <div key={m.id} style={{ background: '#13203b', padding: '10px 14px', borderRadius: 10, fontSize: 14 }}>
                  <strong style={{ color: '#38bdf8', marginRight: 8 }}>{m.user_name}:</strong>
                  {m.text}
                </div>
              ))}
            </div>
            {chatError && (
              <div style={{ padding: '0 16px 8px', color: '#f87171', fontSize: 12 }}>
                {chatError}
              </div>
            )}
            <form onSubmit={sendChat} style={{ display: 'flex', gap: 10, padding: 16, borderTop: '1px solid #1e293b' }}>
              <input className="input" placeholder={user ? 'Type your message...' : 'Log in to chat'} value={chatText} onChange={(e) => setChatText(e.target.value)} />
              <button type="submit" className="btn btn-blue">Send</button>
            </form>
          </div>
        </div>
      )}

      {/* PAGE: LEADERBOARD */}
      {page === 'ranks' && (
        <div className="container page-shell" style={{ maxWidth: 720 }}>
          <div className="panel">
            <div className="panel-header">Global Prediction Leaderboard</div>
            <div className="panel-body">
              {leaderboard.map((u, idx) => (
                <div key={u.user_id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 14px', background: '#13203b', borderRadius: 10 }}>
                  <div>
                    <strong style={{ color: '#38bdf8', marginRight: 12 }}>#{idx + 1}</strong>
                    <strong>{u.name}</strong>
                    <span style={{ color: '#94a3b8', fontSize: 12, marginLeft: 10 }}>({u.predictions_made} predictions)</span>
                  </div>
                  <strong style={{ color: '#4ade80', fontSize: 16 }}>{u.total_points} pts</strong>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Footer */}
      <footer style={{ borderTop: '1px solid #1e293b', background: '#050911', padding: '24px 5%', marginTop: 40, textAlign: 'center', color: '#64748b', fontSize: 13 }}>
        <div className="container" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
          <div style={{ fontWeight: 800, color: '#f8fafc', letterSpacing: '0.5px' }}>
            KRIK<span style={{ color: '#38bdf8' }}>BUZZ</span> LIVE
          </div>
          <div>Real-time Cricket Broadcast • Predictions • Fan Zone</div>
          <div style={{ display: 'flex', gap: 16 }}>
            <button onClick={() => navigate('home')} style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}>Home</button>
            <button onClick={() => navigate('live')} style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}>Live Match</button>
            <button onClick={() => navigate('ranks')} style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}>Leaderboard</button>
          </div>
        </div>
      </footer>

      {/* Auth Modal */}
      {showAuth && (
        <div className="modal-backdrop" onClick={() => setShowAuth(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', gap: 8 }}>
              <button className={`btn ${authMode === 'login' ? 'btn-blue' : 'btn-outline'}`} style={{ flex: 1 }} onClick={() => setAuthMode('login')}>Login</button>
              <button className={`btn ${authMode === 'signup' ? 'btn-blue' : 'btn-outline'}`} style={{ flex: 1 }} onClick={() => setAuthMode('signup')}>Sign Up</button>
            </div>
            <form onSubmit={handleAuth} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {authMode === 'signup' && <input className="input" placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} required />}
              <input className="input" type="email" placeholder="Email" value={email} onChange={(e) => setEmail(e.target.value)} required />
              <input className="input" type="password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} required />
              {authError && <div style={{ color: '#f87171', fontSize: 12 }}>{authError}</div>}
              <button type="submit" className="btn btn-blue">{authMode === 'signup' ? 'Create Account' : 'Log In'}</button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}