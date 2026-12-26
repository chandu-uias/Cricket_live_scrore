const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");

const file = path.join(__dirname, "..", "data.json");

function initial() {
  return {
    users: [],
    matches: [{
      id: "demo",
      name: "India vs Australia",
      teamA: "India",
      teamB: "Australia",
      score: { runs: 0, wickets: 0, balls: 0, overs: "0.0" },
      status: "live",
      innings: 1,
      inningsStatus: "active",
      inningsSummaries: []
    }],
    balls: [],
    predictions: [],
    chat: [],
    pushSubscriptions: []
  };
}

const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : initial();
let pool = null;
let persisted = emptyState();
let saveQueue = Promise.resolve();

for (const match of data.matches) {
  if (match.innings) continue;
  const matchBalls = data.balls
    .filter((ball) => ball.matchId === match.id)
    .sort((a, b) => a.seq - b.seq);
  matchBalls.forEach((ball, index) => {
    const inningsBall = index % 120;
    ball.innings = Math.floor(index / 120) + 1;
    ball.over = Math.floor(inningsBall / 6);
    ball.ball = (inningsBall % 6) + 1;
  });
  match.innings = Math.max(1, Math.ceil(matchBalls.length / 120));
  match.inningsStatus = "active";
  match.inningsSummaries ||= [];
  const currentBalls = matchBalls.filter((ball) => ball.innings === match.innings && ball.legal);
  match.score = {
    runs: currentBalls.reduce((sum, ball) => sum + ball.runs, 0),
    wickets: currentBalls.filter((ball) => ball.wicket).length,
    balls: currentBalls.length,
    overs: `${Math.floor(currentBalls.length / 6)}.${currentBalls.length % 6}`
  };
}
data.pushSubscriptions ||= [];

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function emptyState() {
  return { users: [], matches: [], balls: [], predictions: [], chat: [], pushSubscriptions: [] };
}

function keyMap(rows, keyFor) {
  return new Map(rows.map((row) => [keyFor(row), row]));
}

async function syncRows(client, before, after, keyFor, upsert, remove) {
  const oldRows = keyMap(before, keyFor);
  const newRows = keyMap(after, keyFor);

  for (const [key, row] of newRows) {
    if (JSON.stringify(oldRows.get(key)) !== JSON.stringify(row)) {
      await upsert(client, row);
    }
  }
  for (const key of oldRows.keys()) {
    if (!newRows.has(key)) await remove(client, key);
  }
}

async function persist(snapshot) {
  if (!pool) {
    fs.writeFileSync(file, JSON.stringify(snapshot, null, 2));
    persisted = snapshot;
    return;
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await syncRows(client, persisted.users, snapshot.users, (row) => row.id,
      (db, row) => db.query(
        `INSERT INTO users(id, email, password_hash, name, role)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO UPDATE SET email=EXCLUDED.email,
         password_hash=EXCLUDED.password_hash, name=EXCLUDED.name, role=EXCLUDED.role`,
        [row.id, row.email, row.passwordHash, row.name, row.role]),
      (db, key) => db.query("DELETE FROM users WHERE id=$1", [key]));

    await syncRows(client, persisted.matches, snapshot.matches, (row) => row.id,
      (db, row) => db.query(
        `INSERT INTO matches(id, name, team_a, team_b, runs, wickets, legal_balls,
          status, innings, innings_status, innings_summaries)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb)
         ON CONFLICT (id) DO UPDATE SET name=EXCLUDED.name, team_a=EXCLUDED.team_a,
          team_b=EXCLUDED.team_b, runs=EXCLUDED.runs, wickets=EXCLUDED.wickets,
          legal_balls=EXCLUDED.legal_balls, status=EXCLUDED.status,
          innings=EXCLUDED.innings, innings_status=EXCLUDED.innings_status,
          innings_summaries=EXCLUDED.innings_summaries`,
        [row.id, row.name, row.teamA, row.teamB, row.score.runs, row.score.wickets,
          row.score.balls, row.status, row.innings, row.inningsStatus,
          JSON.stringify(row.inningsSummaries || [])]),
      (db, key) => db.query("DELETE FROM matches WHERE id=$1", [key]));

    await syncRows(client, persisted.balls, snapshot.balls,
      (row) => `${row.matchId}:${row.seq}`,
      (db, row) => db.query(
        `INSERT INTO balls(match_id, seq, innings, over_number, ball_number, runs,
          wicket, batter, bowler, legal, occurred_at, commentary)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
         ON CONFLICT (match_id, seq) DO UPDATE SET commentary=EXCLUDED.commentary`,
        [row.matchId, row.seq, row.innings, row.over, row.ball, row.runs, row.wicket,
          row.batter, row.bowler, row.legal, row.timestamp, row.commentary]),
      (db, key) => {
        const [matchId, seq] = key.split(":");
        return db.query("DELETE FROM balls WHERE match_id=$1 AND seq=$2", [matchId, Number(seq)]);
      });

    await syncRows(client, persisted.predictions, snapshot.predictions, (row) => row.id,
      (db, row) => db.query(
        `INSERT INTO predictions(id, match_id, user_id, innings, over_number, bucket, points)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (id) DO UPDATE SET bucket=EXCLUDED.bucket, points=EXCLUDED.points`,
        [row.id, row.matchId, row.userId, row.innings, row.over, row.bucket, row.points ?? null]),
      (db, key) => db.query("DELETE FROM predictions WHERE id=$1", [key]));

    await syncRows(client, persisted.chat, snapshot.chat, (row) => row.id,
      (db, row) => db.query(
        `INSERT INTO chat_messages(id, match_id, user_id, name, text, created_at)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (id) DO UPDATE SET text=EXCLUDED.text`,
        [row.id, row.matchId, row.userId, row.name, row.text, row.createdAt]),
      (db, key) => db.query("DELETE FROM chat_messages WHERE id=$1", [key]));

    await syncRows(client, persisted.pushSubscriptions, snapshot.pushSubscriptions || [],
      (row) => row.endpoint,
      (db, row) => db.query(
        `INSERT INTO push_subscriptions(endpoint, user_id, subscription)
         VALUES ($1,$2,$3::jsonb)
         ON CONFLICT (endpoint) DO UPDATE SET user_id=EXCLUDED.user_id,
          subscription=EXCLUDED.subscription`,
        [row.endpoint, row.userId, JSON.stringify(row)]),
      (db, key) => db.query("DELETE FROM push_subscriptions WHERE endpoint=$1", [key]));

    await client.query("COMMIT");
    persisted = snapshot;
    fs.writeFileSync(file, JSON.stringify(snapshot, null, 2));
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

function save() {
  const snapshot = clone(data);
  const operation = saveQueue.then(() => persist(snapshot));
  saveQueue = operation.catch((error) => {
    console.error("Could not persist Krikbuzz state:", error.message);
  });
  return operation;
}

async function loadPostgresState() {
  const [users, matches, balls, predictions, chat, subscriptions] = await Promise.all([
    pool.query("SELECT id, email, password_hash, name, role FROM users"),
    pool.query("SELECT * FROM matches"),
    pool.query("SELECT * FROM balls ORDER BY match_id, seq"),
    pool.query("SELECT * FROM predictions"),
    pool.query("SELECT * FROM chat_messages ORDER BY created_at"),
    pool.query("SELECT endpoint, user_id, subscription FROM push_subscriptions")
  ]);
  const loaded = {
    users: users.rows.map((row) => ({
      id: row.id, email: row.email, passwordHash: row.password_hash,
      name: row.name, role: row.role
    })),
    matches: matches.rows.map((row) => ({
      id: row.id, name: row.name, teamA: row.team_a, teamB: row.team_b,
      score: {
        runs: row.runs, wickets: row.wickets, balls: row.legal_balls,
        overs: `${Math.floor(row.legal_balls / 6)}.${row.legal_balls % 6}`
      },
      status: row.status, innings: row.innings, inningsStatus: row.innings_status,
      inningsSummaries: row.innings_summaries || []
    })),
    balls: balls.rows.map((row) => ({
      type: "ball", matchId: row.match_id, seq: row.seq, innings: row.innings,
      over: row.over_number, ball: row.ball_number, runs: row.runs, wicket: row.wicket,
      batter: row.batter, bowler: row.bowler, legal: row.legal,
      timestamp: row.occurred_at, commentary: row.commentary
    })),
    predictions: predictions.rows.map((row) => ({
      id: row.id, matchId: row.match_id, userId: row.user_id,
      innings: row.innings, over: row.over_number, bucket: row.bucket, points: row.points
    })),
    chat: chat.rows.map((row) => ({
      id: row.id, matchId: row.match_id, userId: row.user_id,
      name: row.name, text: row.text, createdAt: row.created_at
    })),
    pushSubscriptions: subscriptions.rows.map((row) => row.subscription)
  };
  Object.keys(data).forEach((key) => delete data[key]);
  Object.assign(data, loaded);
}

async function init() {
  if (!process.env.DATABASE_URL) return;
  pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.PGSSL === "false" ? false :
      process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false
  });
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('fan', 'admin'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS users_email_lower_idx ON users (LOWER(email));
    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      team_a TEXT NOT NULL,
      team_b TEXT NOT NULL,
      runs INTEGER NOT NULL DEFAULT 0,
      wickets INTEGER NOT NULL DEFAULT 0,
      legal_balls INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'live',
      innings INTEGER NOT NULL DEFAULT 1,
      innings_status TEXT NOT NULL DEFAULT 'active',
      innings_summaries JSONB NOT NULL DEFAULT '[]'::jsonb
    );
    CREATE TABLE IF NOT EXISTS balls (
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      seq INTEGER NOT NULL,
      innings INTEGER NOT NULL,
      over_number INTEGER NOT NULL,
      ball_number INTEGER NOT NULL,
      runs INTEGER NOT NULL,
      wicket BOOLEAN NOT NULL,
      batter TEXT NOT NULL,
      bowler TEXT NOT NULL,
      legal BOOLEAN NOT NULL,
      occurred_at TIMESTAMPTZ NOT NULL,
      commentary TEXT NOT NULL,
      PRIMARY KEY (match_id, seq)
    );
    CREATE INDEX IF NOT EXISTS balls_match_innings_idx ON balls(match_id, innings, seq);
    CREATE TABLE IF NOT EXISTS predictions (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      innings INTEGER NOT NULL,
      over_number INTEGER NOT NULL,
      bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
      points INTEGER,
      UNIQUE(match_id, user_id, innings, over_number)
    );
    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL
    );
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      subscription JSONB NOT NULL
    )
  `);

  const matchCount = await pool.query("SELECT COUNT(*)::int AS count FROM matches");
  if (matchCount.rows[0].count > 0) {
    await loadPostgresState();
    persisted = clone(data);
    return;
  }

  data.matches.forEach((match) => {
    match.innings ||= 1;
    match.inningsStatus ||= "active";
    match.inningsSummaries ||= [];
  });
  data.balls.forEach((ball) => { ball.innings ||= 1; });
  data.pushSubscriptions ||= [];
  persisted = emptyState();
  await save();
}

module.exports = {
  data,
  save,
  init,
  reset() {
    Object.keys(data).forEach((key) => delete data[key]);
    Object.assign(data, initial());
    return save();
  }
};
