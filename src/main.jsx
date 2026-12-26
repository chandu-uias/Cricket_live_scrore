import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

const API = "";
const matchId = "demo";

async function api(path, options = {}) {
  const token = localStorage.getItem("krikbuzz-token");
  const response = await fetch(`${API}${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers
    }
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || "Request failed");
  return body;
}

function App() {
  const [match, setMatch] = useState(null);
  const [balls, setBalls] = useState([]);
  const [leaderboard, setLeaderboard] = useState([]);
  const [messages, setMessages] = useState([]);
  const [answer, setAnswer] = useState("");
  const [question, setQuestion] = useState("");
  const [chat, setChat] = useState("");
  const [bucket, setBucket] = useState("0-5");
  const [authOpen, setAuthOpen] = useState(false);
  const [authMode, setAuthMode] = useState("login");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [inningsSummaries, setInningsSummaries] = useState([]);
  const [user, setUser] = useState(() => JSON.parse(localStorage.getItem("krikbuzz-user") || "null"));
  const lastSeq = useRef(0);

  async function refresh() {
    try {
      setLoading(true);
      const matches = await api("/api/matches");
      setMatch(matches.find((item) => item.id === matchId) || matches[0]);
      const replay = await api(`/api/matches/${matchId}/balls?since=0`);
      setBalls(replay.balls.slice(-20).reverse());
      lastSeq.current = replay.balls.at(-1)?.seq || 0;
      const board = await api(`/api/matches/${matchId}/leaderboard`);
      setLeaderboard(board.leaderboard || []);
      const chatHistory = await api(`/api/matches/${matchId}/chat`);
      setMessages((chatHistory.messages || []).reverse());
      const summaries = await api(`/api/matches/${matchId}/innings-summary`);
      setInningsSummaries(summaries.summaries || []);
      setError("");
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let socket;
    let timer;
    let cancelled = false;
    function connect() {
      const protocol = location.protocol === "https:" ? "wss:" : "ws:";
      socket = new WebSocket(`${protocol}//${location.host}/ws?matchId=${matchId}&since=${lastSeq.current}`);
      socket.onmessage = (event) => {
        const packet = JSON.parse(event.data);
        if (packet.type === "ball") {
          if (packet.seq <= lastSeq.current) return;
          lastSeq.current = packet.seq;
          setBalls((current) => [packet, ...current.filter((ball) => ball.seq !== packet.seq)].slice(0, 20));
          setMatch((current) => current ? {
            ...current,
            score: {
              runs: (current.score?.runs || 0) + packet.runs,
              wickets: (current.score?.wickets || 0) + (packet.wicket ? 1 : 0),
              balls: (current.score?.balls || 0) + (packet.legal ? 1 : 0),
              overs: `${Math.floor(((current.score?.balls || 0) + 1) / 6)}.${(((current.score?.balls || 0) + 1) % 6)}`
            }
          } : current);
          if (packet.wicket && "Notification" in window && Notification.permission === "granted") {
            new Notification("Wicket!", { body: `${match?.teamA || "India"} wicket: ${packet.batter} is out.`, icon: "/icon.svg" });
          }
        } else if (packet.type === "chat") {
          setMessages((current) => [packet.message, ...current].slice(0, 50));
        } else if (packet.type === "commentary") {
          setBalls((current) => current.map((ball) =>
            ball.seq === packet.seq ? { ...ball, commentary: packet.commentary } : ball));
        } else if (packet.type === "innings-summary") {
          setInningsSummaries((current) => [...current, packet.summary]);
        } else if (packet.type === "leaderboard") {
          setLeaderboard(packet.leaderboard);
        } else if (packet.type === "innings-start") {
          setMatch((current) => current ? {
            ...current,
            innings: packet.innings,
            score: packet.score
          } : current);
        } else if (packet.type === "sync") {
          setMatch(packet.match);
          setInningsSummaries(packet.summaries || []);
        }
      };
      socket.onclose = () => {
        if (!cancelled) timer = setTimeout(connect, 1500);
      };
    }
    refresh().then(() => {
      if (!cancelled) connect();
    });
    return () => {
      cancelled = true;
      clearTimeout(timer);
      socket?.close();
    };
  }, []);

  async function submitPrediction() {
    try {
      const balls = match?.score?.balls || 0;
      const over = Math.ceil(balls / 6) + 1;
      await api(`/api/matches/${matchId}/predictions`, {
        method: "POST",
        body: JSON.stringify({ innings: match?.innings || 1, over, bucket })
      });
      setError("Prediction saved");
    } catch (err) { setError(err.message); }
  }

  async function sendChat(event) {
    event.prevent?.();
    if (!chat.trim()) return;
    try {
      await api(`/api/matches/${matchId}/chat`, { method: "POST", body: JSON.stringify({ text: chat }) });
      setChat("");
      setError("");
    } catch (err) { setError(err.message); }
  }

  async function ask(event) {
    event.preventDefault();
    if (!question.trim()) return;
    try {
      const result = await api(`/api/matches/${matchId}/ask`, { method: "POST", body: JSON.stringify({ question }) });
      setAnswer(result.answer);
    } catch (err) { setError(err.message); }
  }

  function askByVoice() {
    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      setError("Voice input is not supported by this browser");
      return;
    }
    const recognition = new SpeechRecognition();
    recognition.lang = "en-IN";
    recognition.onresult = (event) => setQuestion(event.results[0][0].transcript);
    recognition.onerror = () => setError("Could not hear that question");
    recognition.start();
  }

  async function enableWicketNotifications() {
    if (!("Notification" in window)) {
      setError("Notifications are not supported by this browser");
      return;
    }
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      setError("Notification permission not granted");
      return;
    }
    try {
      const registration = await navigator.serviceWorker.ready;
      const keyResponse = await api("/api/push/public-key");
      if (!keyResponse.publicKey) {
        setError("Wicket notifications enabled in browser; server VAPID keys not configured");
        return;
      }
      const keyBytes = Uint8Array.from(atob(keyResponse.publicKey.replace(/-/g, "+").replace(/_/g, "/"))
        .split("").map((character) => character.charCodeAt(0)));
      const subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: keyBytes
      });
      await api("/api/push/subscribe", {
        method: "POST",
        body: JSON.stringify(subscription)
      });
      setError("Wicket push notifications enabled");
    } catch (err) {
      setError(err.message || "Could not enable push notifications");
    }
  }

  async function authenticate(event) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const payload = Object.fromEntries(form);
    try {
      const result = await api(`/api/auth/${authMode}`, { method: "POST", body: JSON.stringify(payload) });
      localStorage.setItem("krikbuzz-token", result.token);
      localStorage.setItem("krikbuzz-user", JSON.stringify(result.user));
      setUser(result.user);
      setAuthOpen(false);
      setError("");
    } catch (err) { setError(err.message); }
  }

  function logout() {
    localStorage.removeItem("krikbuzz-token");
    localStorage.removeItem("krikbuzz-user");
    setUser(null);
  }

  if (loading && !match) return <main className="loading">Loading live match…</main>;

  return (
    <main>
      <header>
        <div className="brand"><span>KB</span> Krikbuzz <b>LIVE</b></div>
        <div>
          <button className="login" onClick={enableWicketNotifications} aria-label="Enable wicket notifications">🔔</button>
          {user ? <button className="user" onClick={logout}>{user.name} · Logout</button> :
            <button className="login" onClick={() => setAuthOpen(true)}>Log in</button>}
        </div>
      </header>

      {error && <div className="toast" role="status">{error}</div>}

      <section className="hero">
        <div>
          <p className="live"><i /> LIVE · DEMO MATCH</p>
          <h1>{match?.teamA || "India"} <span>vs</span> {match?.teamB || "Australia"}</h1>
          <div className="score">{match?.score?.runs || 0}<small>/{match?.score?.wickets || 0}</small></div>
          <p className="overs">Innings {match?.innings || 1} · {match?.score?.overs || "0.0"} overs · Run rate {match?.score?.balls ? ((match.score.runs / match.score.balls) * 6).toFixed(2) : "0.00"}</p>
        </div>
        <div className="prediction">
          <p>Predict next over</p>
          <div className="buckets">
            {["0-5", "6-10", "11+"].map((item) => (
              <button key={item} className={bucket === item ? "active" : ""} onClick={() => setBucket(item)}>{item}</button>
            ))}
          </div>
          <button className="predict" onClick={submitPrediction}>Lock prediction</button>
        </div>
      </section>

      <div className="grid">
        <section className="card feed">
          <h2>Ball by ball</h2>
          {balls.length ? balls.map((ball) => (
            <article key={ball.seq} className={ball.wicket ? "wicket" : ""}>
              <div className="ball-number">{ball.over}.{ball.ball}</div>
              <div><strong>{ball.wicket ? "WICKET" : ball.runs ? `${ball.runs} run${ball.runs > 1 ? "s" : ""}` : "DOT"}</strong><p>{ball.commentary}</p></div>
              <b className="ball-score">{ball.wicket ? "W" : ball.runs}</b>
            </article>
          )) : <p className="empty">Waiting for the first ball…</p>}
        </section>

        <aside>
          <section className="card ask">
            <h2>Ask the match</h2>
            <form onSubmit={ask}>
              <input value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Who is the top scorer?" aria-label="Question" />
              <button type="button" onClick={askByVoice} aria-label="Ask by voice">🎙</button>
              <button aria-label="Ask">→</button>
            </form>
            {answer && <p className="answer">{answer}</p>}
          </section>
          <section className="card leaderboard">
            <h2>Leaderboard</h2>
            {leaderboard.length ? leaderboard.slice(0, 10).map((row, index) => (
              <div key={row.user.id || index}><span>{index + 1}</span><p>{row.user.name || "Fan"}</p><b>{row.points}</b></div>
            )) : <p className="empty">No predictions yet</p>}
          </section>
        </aside>
      </div>

      <section className="card chat">
        <h2>Fan chat</h2>
        <form onSubmit={sendChat}>
          <input value={chat} onChange={(event) => setChat(event.target.value)} placeholder={user ? "Say something…" : "Log in to chat"} disabled={!user} aria-label="Chat message" />
          <button disabled={!user}>Send</button>
        </form>
        <div className="messages">
          {messages.length ? messages.map((message) => <p key={message.id}><b>{message.name}</b> {message.text}</p>) : <p className="empty">Chat is ready. Be kind.</p>}
        </div>
      </section>

      {inningsSummaries.length > 0 && (
        <section className="card chat innings">
          <h2>AI innings summary</h2>
          {inningsSummaries.slice(-1).map((summary) => (
            <div key={summary.innings}>
              <strong>Innings {summary.innings}</strong>
              <ol>{summary.highlights.map((highlight, index) => <li key={index}>{highlight}</li>)}</ol>
            </div>
          ))}
        </section>
      )}

      {authOpen && (
        <div className="modal" role="dialog" aria-modal="true" aria-labelledby="auth-title">
          <form onSubmit={authenticate}>
            <button type="button" className="close" onClick={() => setAuthOpen(false)}>×</button>
            <h2 id="auth-title">{authMode === "login" ? "Welcome back" : "Join the match"}</h2>
            {authMode === "signup" && <input name="name" placeholder="Name" required />}
            <input name="email" type="email" placeholder="Email" required />
            <input name="password" type="password" placeholder="Password" required minLength="6" />
            <button className="auth-submit">{authMode === "login" ? "Log in" : "Sign up"}</button>
            <button type="button" className="switch" onClick={() => setAuthMode(authMode === "login" ? "signup" : "login")}>
              {authMode === "login" ? "Create an account" : "Already have an account?"}
            </button>
          </form>
        </div>
      )}
    </main>
  );
}

createRoot(document.getElementById("root")).render(<App />);
