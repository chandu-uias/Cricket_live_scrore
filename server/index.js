require("dotenv").config();

const express = require("express");
const cors = require("cors");
const http = require("http");
const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");
const { WebSocketServer, WebSocket } = require("ws");
const path = require("path");
const store = require("./store");
const webpush = require("web-push");
const { generateCommentary, moderateChat, answerMatchQuestion, generateInningsSummary } = require("./ai");
let Redis;
try { Redis = require("ioredis"); } catch { Redis = null; }

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3001;
const JWT_SECRET = process.env.JWT_SECRET || "krikbuzz-local-development-secret";
const chatWindows = new Map();
const redisUrl = process.env.REDIS_URL;
if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY && process.env.VAPID_SUBJECT) {
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT,
    process.env.VAPID_PUBLIC_KEY,
    process.env.VAPID_PRIVATE_KEY
  );
}
let redisPub = null;
let redisSub = null;
if (redisUrl && Redis) {
  redisPub = new Redis(redisUrl);
  redisSub = new Redis(redisUrl);
  redisSub.subscribe("krikbuzz:balls", "krikbuzz:chat");
  redisSub.on("message", (_channel, payload) => {
    const message = JSON.parse(payload);
    wss?.clients?.forEach((client) => {
      if (client.readyState === WebSocket.OPEN &&
          (!message.matchId || client.matchId === message.matchId)) {
        client.send(JSON.stringify(message));
      }
    });
  });
}

async function ensureAdmin() {
  const email = process.env.ADMIN_EMAIL;
  const password = process.env.ADMIN_PASSWORD;
  if (!email || !password) return;
  let admin = store.data.users.find((user) => user.email.toLowerCase() === email.toLowerCase());
  if (!admin) {
    admin = {
      id: "admin",
      email,
      passwordHash: await bcrypt.hash(password, 10),
      name: "Admin",
      role: "admin"
    };
    store.data.users.push(admin);
  } else {
    admin.role = "admin";
  }
  store.save();
}

function publicUser(user) {
  return { id: user.id, email: user.email, name: user.name, role: user.role };
}

function tokenFor(user) {
  return jwt.sign({ sub: user.id, role: user.role }, JWT_SECRET, { expiresIn: "7d" });
}

function auth(req, res, next) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    const user = store.data.users.find((item) => item.id === payload.sub);
    if (!user) return res.status(401).json({ error: "Unauthorized" });
    req.user = user;
    next();
  } catch {
    res.status(401).json({ error: "Unauthorized" });
  }
}

function matchExists(req, res, next) {
  req.match = store.data.matches.find((item) => item.id === req.params.id);
  if (!req.match) return res.status(404).json({ error: "Match not found" });
  next();
}

app.get("/api/health", (_req, res) => res.json({ status: "ok" }));

app.post("/api/auth/signup", async (req, res) => {
  const { email, password, name } = req.body || {};
  if (!email || !password || !name) return res.status(400).json({ error: "email, password and name are required" });
  if (store.data.users.some((user) => user.email.toLowerCase() === email.toLowerCase())) {
    return res.status(409).json({ error: "Email already registered" });
  }
  const user = {
    id: `u${Date.now()}${store.data.users.length}`,
    email,
    passwordHash: await bcrypt.hash(password, 10),
    name,
    role: "fan"
  };
  store.data.users.push(user);
  store.save();
  res.status(201).json({ token: tokenFor(user), user: publicUser(user) });
});

app.post("/api/auth/login", async (req, res) => {
  const { email, password } = req.body || {};
  const user = store.data.users.find((item) => item.email.toLowerCase() === String(email || "").toLowerCase());
  if (!user || !(await bcrypt.compare(password || "", user.passwordHash))) {
    return res.status(401).json({ error: "Invalid credentials" });
  }
  res.json({ token: tokenFor(user), user: publicUser(user) });
});

app.get("/api/matches", (_req, res) => res.json(store.data.matches));

app.get("/api/matches/:id/balls", matchExists, (req, res) => {
  const since = Number(req.query.since || 0);
  const balls = store.data.balls
    .filter((ball) => ball.matchId === req.params.id && ball.seq > since)
    .sort((a, b) => a.seq - b.seq);
  res.json({ balls });
});

app.post("/api/matches/:id/predictions", auth, matchExists, (req, res) => {
  const { innings, over, bucket } = req.body || {};
  if (!["0-5", "6-10", "11+"].includes(bucket)) return res.status(400).json({ error: "Invalid bucket" });
  const exists = store.data.predictions.some((item) =>
    item.matchId === req.params.id && item.userId === req.user.id && item.innings === innings && item.over === over);
  if (exists) return res.status(409).json({ error: "Prediction already submitted" });
  const matchBalls = store.data.balls.filter((ball) => ball.matchId === req.params.id);
  const currentOver = Math.floor(matchBalls.filter((ball) => ball.legal).length / 6);
  if (over <= currentOver) return res.status(423).json({ error: "Prediction is locked" });
  const prediction = {
    id: `p${Date.now()}${req.user.id}`,
    matchId: req.params.id, userId: req.user.id, innings, over, bucket
  };
  store.data.predictions.push(prediction);
  store.save();
  res.status(201).json(prediction);
});

app.get("/api/matches/:id/leaderboard", matchExists, (_req, res) => {
  const users = new Map(store.data.users.map((user) => [user.id, publicUser(user)]));
  const scores = new Map();
  for (const prediction of store.data.predictions.filter((item) => item.matchId === _req.params.id)) {
    scores.set(prediction.userId, (scores.get(prediction.userId) || 0) + (prediction.points || 0));
  }
  const leaderboard = [...scores.entries()].map(([userId, points]) => ({
    user: users.get(userId) || { id: userId, name: "Fan" },
    points
  })).sort((a, b) => b.points - a.points);
  res.json({ leaderboard });
});

app.post("/api/matches/:id/chat", auth, matchExists, async (req, res) => {
  const text = String(req.body?.text || "").trim();
  if (!text) return res.status(400).json({ error: "Message is required" });

  const safe = await moderateChat(text);
  if (!safe) return res.status(422).json({ error: "Message blocked by moderation" });

  const now = Date.now();
  const key = `${req.params.id}:${req.user.id}`;
  const timestamps = (chatWindows.get(key) || []).filter((time) => now - time < 10000);
  if (timestamps.length >= 5) return res.status(429).json({ error: "Rate limit exceeded" });
  timestamps.push(now);
  chatWindows.set(key, timestamps);

  const message = {
    id: `m${now}${req.user.id}`,
    matchId: req.params.id,
    userId: req.user.id,
    name: req.user.name,
    text,
    createdAt: new Date().toISOString()
  };
  store.data.chat.push(message);
  store.save();
  broadcast({ type: "chat", message });
  res.status(201).json(message);
});

app.post("/api/matches/:id/ask", matchExists, async (req, res) => {
  const question = String(req.body?.question || "").trim();
  const balls = store.data.balls.filter((ball) => ball.matchId === req.params.id);
  const runs = balls.reduce((sum, ball) => sum + ball.runs, 0);
  const wickets = balls.filter((ball) => ball.wicket).length;
  const questionLower = question.toLowerCase();
  let answer;
  if (/top scorer|highest scorer|top score/.test(questionLower)) {
    const totals = {};
    balls.forEach((ball) => totals[ball.batter] = (totals[ball.batter] || 0) + ball.runs);
    const top = Object.entries(totals).sort((a, b) => b[1] - a[1])[0];
    answer = top ? `${top[0]} is the top scorer with ${top[1]} runs.` : "No batting runs have been recorded.";
  } else if (/score|runs/.test(questionLower) && !/average|predict/.test(questionLower)) {
    answer = `The current score is ${runs}/${wickets}.`;
  } else if (/wicket/.test(questionLower)) {
    answer = `${wickets} wicket${wickets === 1 ? "" : "s"} have fallen.`;
  } else {
    const aiAnswer = await answerMatchQuestion(question, {
      match: req.match,
      balls: balls.map(({ type, matchId, commentary, ...ball }) => ball)
    });
    answer = aiAnswer || "I can only answer questions supported by the stored match data.";
  }
  res.json({ answer });
});

app.post("/api/matches/:id/simulate", auth, matchExists, (req, res) => {
  if (req.user.role !== "admin") return res.status(403).json({ error: "Admin role required" });
  addDemoBall(req.params.id);
  res.status(201).json(store.data.balls.filter((ball) => ball.matchId === req.params.id).at(-1));
});

app.get("/api/matches/:id/chat", matchExists, (req, res) => {
  const messages = store.data.chat
    .filter((message) => message.matchId === req.params.id)
    .slice(-50);
  res.json({ messages });
});

app.get("/api/push/public-key", (_req, res) => {
  res.json({ publicKey: process.env.VAPID_PUBLIC_KEY || null });
});

app.get("/api/matches/:id/innings-summary", matchExists, (req, res) => {
  res.json({ summaries: req.match.inningsSummaries || [] });
});

app.post("/api/push/subscribe", auth, (req, res) => {
  store.data.pushSubscriptions ||= [];
  const subscription = { userId: req.user.id, ...req.body };
  const exists = store.data.pushSubscriptions.some((item) => item.endpoint === subscription.endpoint);
  if (!exists) store.data.pushSubscriptions.push(subscription);
  store.save();
  res.status(201).json({ subscribed: true });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });

const inningsBatters = ["Virat Kohli", "Rohit Sharma", "KL Rahul"];
const inningsBowlers = ["Mitchell Starc", "Pat Cummins", "Josh Hazlewood"];
const outcomes = [
  { runs: 0, wicket: false }, { runs: 1, wicket: false }, { runs: 2, wicket: false },
  { runs: 4, wicket: false }, { runs: 6, wicket: false }, { runs: 1, wicket: false },
  { runs: 0, wicket: false }, { runs: 1, wicket: false }, { runs: 1, wicket: true }
];

function addDemoBall(matchId) {
  const match = store.data.matches.find((item) => item.id === matchId);
  const previous = store.data.balls.filter((ball) => ball.matchId === matchId);
  const seq = previous.length ? Math.max(...previous.map((ball) => ball.seq)) + 1 : 1;
  const outcome = outcomes[(seq - 1) % outcomes.length];
  const legalBallIndex = previous.filter((ball) => ball.legal).length;
  const over = Math.floor(legalBallIndex / 6);
  const ballInOver = (legalBallIndex % 6) + 1;
  const runs = outcome.runs;
  const wicket = outcome.wicket;
  const ball = {
    type: "ball",
    seq,
    matchId,
    innings: 1,
    over,
    ball: ballInOver,
    runs,
    wicket,
    batter: inningsBatters[Math.floor(legalBallIndex / 18) % inningsBatters.length],
    bowler: inningsBowlers[Math.floor(legalBallIndex / 18) % inningsBowlers.length],
    legal: true,
    timestamp: new Date().toISOString(),
    commentary: wicket
      ? `What a breakthrough! The batter is dismissed on the ${ballInOver}${ballInOver === 1 ? "st" : "th"} ball.`
      : runs === 6
        ? "High, long and over the rope - a magnificent six!"
        : runs === 4
          ? "Placed perfectly through the gap for four."
          : runs ? "Comfortably worked away for a run." : "Beaten by a dot ball."
  };
  store.data.balls.push(ball);

  const legalBalls = store.data.balls.filter((item) => item.matchId === matchId && item.legal);
  match.score.runs = legalBalls.reduce((sum, item) => sum + item.runs, 0);
  match.score.wickets = legalBalls.filter((item) => item.wicket).length;
  match.score.balls = legalBalls.length;
  match.score.overs = `${Math.floor(legalBalls.length / 6)}.${legalBalls.length % 6}`;
  scoreCompletedOver(matchId);
  store.save();

  broadcast({ ...ball });
  if (ball.wicket) sendWicketPush(ball);
  if (legalBalls.length % 120 === 0) createInningsSummary(matchId, legalBalls);
  generateCommentary(ball).then((commentary) => {
    ball.commentary = commentary;
    store.save();
    broadcast({ type: "commentary", matchId, seq: ball.seq, commentary });
  }).catch(() => {});
  return ball;
}

async function createInningsSummary(matchId, inningsBalls) {
  const match = store.data.matches.find((item) => item.id === matchId);
  if (!match) return;
  const innings = inningsBalls.slice(-120);
  const runs = innings.reduce((sum, ball) => sum + ball.runs, 0);
  const wickets = innings.filter((ball) => ball.wicket).length;
  const topScorer = Object.entries(innings.reduce((totals, ball) => {
    totals[ball.batter] = (totals[ball.batter] || 0) + ball.runs;
    return totals;
  }, {})).sort((a, b) => b[1] - a[1])[0];
  let highlights = await generateInningsSummary({
    innings: (match.inningsSummaries?.length || 0) + 1,
    runs,
    wickets,
    topScorer: topScorer ? { name: topScorer[0], runs: topScorer[1] } : null
  });
  if (!highlights) {
    highlights = [
      `${topScorer ? topScorer[0] : "The batting side"} led the scoring.`,
      `The innings finished on ${runs}/${wickets}.`,
      `${wickets} wicket${wickets === 1 ? "" : "s"} fell during the innings.`
    ];
  }
  match.inningsSummaries ||= [];
  match.inningsSummaries.push({ innings: match.inningsSummaries.length + 1, highlights });
  store.save();
  broadcast({ type: "innings-summary", matchId, summary: match.inningsSummaries.at(-1) });
}

async function sendWicketPush(ball) {
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return;
  const payload = JSON.stringify({
    title: "Wicket!",
    body: `${ball.batter} is out. India are batting.`,
    url: "/"
  });
  const subscriptions = store.data.pushSubscriptions || [];
  await Promise.allSettled(subscriptions.map((subscription) =>
    webpush.sendNotification(subscription, payload).catch((error) => {
      if (error.statusCode === 404 || error.statusCode === 410) {
        store.data.pushSubscriptions = subscriptions.filter((item) => item.endpoint !== subscription.endpoint);
        store.save();
      }
    })
  ));
}

function scoreCompletedOver(matchId) {
  const overBalls = store.data.balls
    .filter((item) => item.matchId === matchId && item.legal)
    .sort((a, b) => a.seq - b.seq);
  if (!overBalls.length || overBalls.length % 6 !== 0) return;
  const overNumber = overBalls.length / 6;
  const start = (overNumber - 1) * 6;
  const runs = overBalls.slice(start, start + 6).reduce((sum, item) => sum + item.runs, 0);
  const bucket = runs <= 5 ? "0-5" : runs <= 10 ? "6-10" : "11+";
  const bucketIndex = { "0-5": 0, "6-10": 1, "11+": 2 };

  store.data.predictions
    .filter((item) => item.matchId === matchId && item.innings === 1 && item.over === overNumber)
    .forEach((prediction) => {
      if (prediction.points !== undefined) return;
      const distance = Math.abs(bucketIndex[prediction.bucket] - bucketIndex[bucket]);
      prediction.points = distance === 0 ? 10 : distance === 1 ? 3 : 0;
    });
}

function broadcast(message) {
  if (redisPub) {
    const channel = message.type === "chat" ? "krikbuzz:chat" : "krikbuzz:balls";
    redisPub.publish(channel, JSON.stringify(message));
  } else {
    wss.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN &&
          (!message.matchId || client.matchId === message.matchId)) {
        client.send(JSON.stringify(message));
      }
    });
  }
}

wss.on("connection", (socket, req) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const matchId = url.searchParams.get("matchId") || "demo";
  const since = Number(url.searchParams.get("since") || 0);
  socket.matchId = matchId;
  const missed = store.data.balls
    .filter((ball) => ball.matchId === matchId && ball.seq > since)
    .sort((a, b) => a.seq - b.seq);
  missed.forEach((ball) => socket.send(JSON.stringify({ ...ball })));
});

app.use(express.static(path.join(__dirname, "..", "dist")));
app.use((_req, res) => res.sendFile(path.join(__dirname, "..", "dist", "index.html")));

store.init().catch((error) => {
  console.error("PostgreSQL unavailable; continuing with JSON storage:", error.message);
}).finally(() => {
  ensureAdmin().finally(() => {
    setInterval(() => addDemoBall("demo"), 2500);
    server.listen(PORT, "0.0.0.0", () =>
      console.log(`Krikbuzz Live listening on http://0.0.0.0:${PORT}`));
  });
});
