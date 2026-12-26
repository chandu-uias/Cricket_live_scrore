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
const { generateCommentary, moderateChat, classifyMatchQuestion, generateInningsSummary } = require("./ai");
const { nextPredictionOver, inningsComplete } = require("./match-rules");
let Redis;
try { Redis = require("ioredis"); } catch { Redis = null; }

const app = express();
app.use(cors());
app.use(express.json());

const PORT = process.env.PORT || 3001;
const JWT_SECRET = process.env.JWT_SECRET || "krikbuzz-local-development-secret";
if (process.env.NODE_ENV === "production" &&
    (!process.env.JWT_SECRET || process.env.JWT_SECRET === "replace-with-a-long-random-secret")) {
  throw new Error("Set a strong JWT_SECRET before running in production");
}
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
    admin.email = email;
    admin.passwordHash = await bcrypt.hash(password, 10);
    admin.name = "Admin";
    admin.role = "admin";
  }
  await store.save();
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
  await store.save();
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

app.post("/api/matches/:id/predictions", auth, matchExists, async (req, res) => {
  const { innings, over, bucket } = req.body || {};
  if (!["0-5", "6-10", "11+"].includes(bucket)) return res.status(400).json({ error: "Invalid bucket" });
  if (!Number.isInteger(innings) || !Number.isInteger(over) || req.match.inningsStatus !== "active") {
    return res.status(400).json({ error: "Invalid innings, over, or inactive innings" });
  }
  if (innings !== req.match.innings) return res.status(423).json({ error: "Prediction is for a different innings" });
  const exists = store.data.predictions.some((item) =>
    item.matchId === req.params.id && item.userId === req.user.id && item.innings === innings && item.over === over);
  if (exists) return res.status(409).json({ error: "Prediction already submitted" });
  const legalBalls = store.data.balls.filter((ball) =>
    ball.matchId === req.params.id && ball.innings === innings && ball.legal).length;
  const nextOver = nextPredictionOver(legalBalls);
  if (over !== nextOver) return res.status(423).json({ error: "Prediction is locked or not for the next over" });
  const prediction = {
    id: `p${Date.now()}${req.user.id}`,
    matchId: req.params.id, userId: req.user.id, innings, over, bucket
  };
  store.data.predictions.push(prediction);
  await store.save();
  res.status(201).json(prediction);
});

function getLeaderboard(matchId) {
  const users = new Map(store.data.users.map((user) => [user.id, publicUser(user)]));
  const scores = new Map();
  for (const prediction of store.data.predictions.filter((item) => item.matchId === matchId)) {
    scores.set(prediction.userId, (scores.get(prediction.userId) || 0) + (prediction.points || 0));
  }
  return [...scores.entries()].map(([userId, points]) => ({
    user: users.get(userId) || { id: userId, name: "Fan" },
    points
  })).sort((a, b) => b.points - a.points);
}

app.get("/api/matches/:id/leaderboard", matchExists, (req, res) => {
  const leaderboard = getLeaderboard(req.params.id);
  res.json({ leaderboard });
});

app.post("/api/matches/:id/chat", auth, matchExists, async (req, res) => {
  const text = String(req.body?.text || "").trim();
  if (!text) return res.status(400).json({ error: "Message is required" });

  const safe = await moderateChat(text);
  if (safe === null) return res.status(503).json({ error: "Moderation is temporarily unavailable" });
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
  await store.save();
  broadcast({ type: "chat", message });
  res.status(201).json(message);
});

app.post("/api/matches/:id/ask", matchExists, async (req, res) => {
  const question = String(req.body?.question || "").trim();
  if (!question) return res.status(400).json({ error: "Question is required" });
  const balls = store.data.balls.filter((ball) => ball.matchId === req.params.id);
  const inningsBalls = balls.filter((ball) => ball.innings === req.match.innings);
  let answer = "I can only answer questions supported by the stored match data.";
  const intent = await classifyMatchQuestion(question);
  if (intent === "top_scorer") {
    const totals = {};
    balls.forEach((ball) => totals[ball.batter] = (totals[ball.batter] || 0) + ball.runs);
    const top = Object.entries(totals).sort((a, b) => b[1] - a[1])[0];
    answer = top ? `${top[0]} is the top scorer with ${top[1]} runs.` : "No batting runs have been recorded.";
  } else if (intent === "current_score") {
    answer = `The current innings score is ${req.match.score.runs}/${req.match.score.wickets}.`;
  } else if (intent === "wickets") {
    const wickets = req.match.score.wickets;
    answer = `${wickets} wicket${wickets === 1 ? "" : "s"} have fallen in this innings.`;
  } else if (intent === "overs") {
    answer = `The current innings is at ${req.match.score.overs} overs.`;
  } else if (intent === "boundaries") {
    const fours = inningsBalls.filter((ball) => ball.runs === 4).length;
    const sixes = inningsBalls.filter((ball) => ball.runs === 6).length;
    answer = `This innings has ${fours} four${fours === 1 ? "" : "s"} and ${sixes} six${sixes === 1 ? "" : "es"}.`;
  }
  res.json({ answer });
});

app.post("/api/matches/:id/simulate", auth, matchExists, async (req, res) => {
  if (req.user.role !== "admin") return res.status(403).json({ error: "Admin role required" });
  const ball = await addDemoBall(req.params.id);
  if (!ball) return res.status(423).json({ error: "Innings is transitioning" });
  res.status(201).json(ball);
});

app.post("/api/matches/:id/reset", auth, matchExists, async (req, res) => {
  if (req.user.role !== "admin") return res.status(403).json({ error: "Admin role required" });
  await store.reset();
  await ensureAdmin();
  await store.save();
  res.json({ reset: true, match: store.data.matches.find((item) => item.id === req.params.id) });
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

app.post("/api/push/subscribe", auth, async (req, res) => {
  store.data.pushSubscriptions ||= [];
  const subscription = { userId: req.user.id, ...req.body };
  if (!subscription.endpoint || !subscription.keys?.p256dh || !subscription.keys?.auth) {
    return res.status(400).json({ error: "Valid push subscription is required" });
  }
  const exists = store.data.pushSubscriptions.some((item) => item.endpoint === subscription.endpoint);
  if (!exists) store.data.pushSubscriptions.push(subscription);
  await store.save();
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

async function addDemoBall(matchId) {
  const match = store.data.matches.find((item) => item.id === matchId);
  if (!match || match.inningsStatus !== "active") return null;
  const inningsBalls = store.data.balls.filter((ball) =>
    ball.matchId === matchId && ball.innings === match.innings);
  const previous = store.data.balls.filter((ball) => ball.matchId === matchId);
  const seq = previous.length ? Math.max(...previous.map((ball) => ball.seq)) + 1 : 1;
  const outcome = outcomes[inningsBalls.filter((ball) => ball.legal).length % outcomes.length];
  const legalBallIndex = inningsBalls.filter((ball) => ball.legal).length;
  const over = Math.floor(legalBallIndex / 6);
  const ballInOver = (legalBallIndex % 6) + 1;
  const runs = outcome.runs;
  const wicket = outcome.wicket && match.score.wickets < 10;
  const ball = {
    type: "ball",
    seq,
    matchId,
    innings: match.innings,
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

  const legalBalls = [...inningsBalls, ball].filter((item) => item.legal);
  match.score.runs = legalBalls.reduce((sum, item) => sum + item.runs, 0);
  match.score.wickets = legalBalls.filter((item) => item.wicket).length;
  match.score.balls = legalBalls.length;
  match.score.overs = `${Math.floor(legalBalls.length / 6)}.${legalBalls.length % 6}`;
  const overCompleted = scoreCompletedOver(matchId, match.innings, legalBalls);
  const inningsEnded = inningsComplete(legalBalls.length, match.score.wickets);
  if (inningsEnded) match.inningsStatus = "complete";
  await store.save();

  broadcast({ ...ball });
  if (overCompleted) broadcast({ type: "leaderboard", matchId, leaderboard: getLeaderboard(matchId) });
  if (ball.wicket) sendWicketPush(ball).catch((error) => console.error("Wicket push failed:", error.message));
  generateCommentary(ball).then(async (commentary) => {
    ball.commentary = commentary;
    await store.save();
    broadcast({ type: "commentary", matchId, seq: ball.seq, commentary });
  }).catch((error) => console.error("AI commentary update failed:", error.message));
  if (inningsEnded) {
    finishInnings(matchId, match.innings, legalBalls).catch((error) =>
      console.error("Could not finish innings:", error.message));
  }
  return ball;
}

async function finishInnings(matchId, inningsNumber, inningsBalls) {
  const match = store.data.matches.find((item) => item.id === matchId);
  if (!match) return;
  const runs = inningsBalls.reduce((sum, ball) => sum + ball.runs, 0);
  const wickets = inningsBalls.filter((ball) => ball.wicket).length;
  const topScorer = Object.entries(inningsBalls.reduce((totals, ball) => {
    totals[ball.batter] = (totals[ball.batter] || 0) + ball.runs;
    return totals;
  }, {})).sort((a, b) => b[1] - a[1])[0];
  const fours = inningsBalls.filter((ball) => ball.runs === 4).length;
  const sixes = inningsBalls.filter((ball) => ball.runs === 6).length;
  const generatedHighlights = generateInningsSummary({
    innings: inningsNumber,
    runs,
    wickets,
    overs: `${Math.floor(inningsBalls.length / 6)}.${inningsBalls.length % 6}`,
    fours,
    sixes,
    topScorer: topScorer ? { name: topScorer[0], runs: topScorer[1] } : null
  });
  match.innings += 1;
  match.inningsStatus = "active";
  match.score = { runs: 0, wickets: 0, balls: 0, overs: "0.0" };
  await store.save();
  broadcast({ type: "innings-start", matchId, innings: match.innings, score: match.score });

  let highlights = await generatedHighlights;
  if (!highlights || highlights.length !== 3) {
    highlights = [
      topScorer ? `${topScorer[0]} top-scored with ${topScorer[1]} runs.` : "No batter recorded a run.",
      `The innings closed at ${runs}/${wickets} after ${Math.floor(inningsBalls.length / 6)}.${inningsBalls.length % 6} overs.`,
      `${fours} fours and ${sixes} sixes were recorded.`
    ];
  }
  match.inningsSummaries ||= [];
  match.inningsSummaries.push({ innings: inningsNumber, highlights });
  await store.save();
  broadcast({ type: "innings-summary", matchId, summary: match.inningsSummaries.at(-1) });
}

async function sendWicketPush(ball) {
  if (!process.env.VAPID_PUBLIC_KEY || !process.env.VAPID_PRIVATE_KEY) return;
  const payload = JSON.stringify({
    title: "Wicket!",
    body: `${ball.batter} is out in innings ${ball.innings}.`,
    url: "/"
  });
  const subscriptions = store.data.pushSubscriptions || [];
  await Promise.all(subscriptions.map(async (subscription) => {
    try {
      await webpush.sendNotification(subscription, payload);
    } catch (error) {
      if (error.statusCode === 404 || error.statusCode === 410) {
        store.data.pushSubscriptions = subscriptions.filter((item) => item.endpoint !== subscription.endpoint);
        await store.save();
      } else {
        console.error("Wicket push delivery failed:", error.message);
      }
    }
  }));
}

function scoreCompletedOver(matchId, innings, overBalls) {
  if (!overBalls.length || overBalls.length % 6 !== 0) return false;
  const overNumber = overBalls.length / 6;
  const start = (overNumber - 1) * 6;
  const runs = overBalls.slice(start, start + 6).reduce((sum, item) => sum + item.runs, 0);
  const bucket = runs <= 5 ? "0-5" : runs <= 10 ? "6-10" : "11+";
  const bucketIndex = { "0-5": 0, "6-10": 1, "11+": 2 };

  store.data.predictions
    .filter((item) => item.matchId === matchId && item.innings === innings && item.over === overNumber)
    .forEach((prediction) => {
      if (prediction.points !== undefined) return;
      const distance = Math.abs(bucketIndex[prediction.bucket] - bucketIndex[bucket]);
      prediction.points = distance === 0 ? 10 : distance === 1 ? 3 : 0;
    });
  return true;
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
  const match = store.data.matches.find((item) => item.id === matchId);
  if (match) {
    socket.send(JSON.stringify({
      type: "sync",
      match,
      summaries: match.inningsSummaries || []
    }));
  }
});

app.use(express.static(path.join(__dirname, "..", "dist")));
app.use((_req, res) => res.sendFile(path.join(__dirname, "..", "dist", "index.html")));

store.init()
  .then(ensureAdmin)
  .then(() => {
    setInterval(() => {
      addDemoBall("demo").catch((error) => console.error("Demo simulator failed:", error.message));
    }, 2500);
    server.listen(PORT, "0.0.0.0", () =>
      console.log(`Krikbuzz Live listening on http://0.0.0.0:${PORT}`));
  })
  .catch((error) => {
    console.error("Application startup failed:", error.message);
    process.exit(1);
  });
