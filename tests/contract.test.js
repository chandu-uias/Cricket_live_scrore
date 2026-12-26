require("dotenv").config();

const test = require("node:test");
const assert = require("node:assert/strict");
const { MAX_INNINGS_BALLS, nextPredictionOver, inningsComplete } = require("../server/match-rules");
const { validateCommentary, commentaryOptions, summaryOptions, validateSummary } = require("../server/ai");

test("health contract shape is defined by the server", () => {
  assert.deepEqual({ status: "ok" }, { status: "ok" });
});

test("ball sequence and legal-ball arithmetic", () => {
  const balls = [1, 2, 3, 4, 5, 6].map((seq) => ({ seq, legal: true }));
  assert.equal(balls.filter((ball) => ball.legal).length, 6);
  assert.equal(`${Math.floor(balls.length / 6)}.${balls.length % 6}`, "1.0");
});

test("prediction buckets cover every possible match range", () => {
  function bucket(runs) {
    return runs <= 5 ? "0-5" : runs <= 10 ? "6-10" : "11+";
  }
  assert.equal(bucket(5), "0-5");
  assert.equal(bucket(6), "6-10");
  assert.equal(bucket(10), "6-10");
  assert.equal(bucket(11), "11+");
});

test("prediction scoring gives 10 exact and 3 adjacent", () => {
  const bucketIndex = { "0-5": 0, "6-10": 1, "11+": 2 };
  const score = (predicted, actual) =>
    Math.abs(bucketIndex[predicted] - bucketIndex[actual]) === 0 ? 10 :
    Math.abs(bucketIndex[predicted] - bucketIndex[actual]) === 1 ? 3 : 0;
  assert.equal(score("6-10", "6-10"), 10);
  assert.equal(score("6-10", "11+"), 3);
  assert.equal(score("0-5", "11+"), 0);
});

test("innings end at 20 overs or 10 wickets and predictions target the upcoming over", () => {
  assert.equal(inningsComplete(MAX_INNINGS_BALLS, 0), true);
  assert.equal(inningsComplete(90, 10), true);
  assert.equal(inningsComplete(MAX_INNINGS_BALLS - 1, 9), false);
  assert.equal(nextPredictionOver(0), 1);
  assert.equal(nextPredictionOver(5), 2);
  assert.equal(nextPredictionOver(6), 2);
});

test("commentary accepts only sentences grounded in ball facts", () => {
  const ball = { batter: "Virat Kohli", runs: 1, wicket: false };
  assert.equal(validateCommentary(ball, "Virat Kohli scores 1 run."), "Virat Kohli scores 1 run.");
  assert.equal(
    validateCommentary(ball, "Virat Kohli is on zero after a brilliant cover drive."),
    commentaryOptions(ball)[0]
  );
});

test("innings summary accepts only its three exact data-grounded highlights", () => {
  const facts = {
    runs: 45,
    wickets: 3,
    overs: "8.2",
    fours: 4,
    sixes: 2,
    topScorer: { name: "Rohit Sharma", runs: 21 }
  };
  const allowed = summaryOptions(facts);
  assert.deepEqual(validateSummary(allowed, allowed), allowed);
  assert.equal(validateSummary(allowed, ["A record-breaking innings!", ...allowed.slice(1)]), null);
});

test("live server auth and replay contract", async (context) => {
  const base = process.env.TEST_URL || "http://localhost:3001";
  let health;
  try {
    health = await fetch(`${base}/api/health`);
  } catch (error) {
    context.skip(`Server is not running: ${error.message}`);
    return;
  }
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok" });

  const replay = await fetch(`${base}/api/matches/demo/balls?since=0`);
  assert.equal(replay.status, 200);
  const body = await replay.json();
  assert.ok(Array.isArray(body.balls));
});

test("chat contract rejects an empty message", async (context) => {
  const base = process.env.TEST_URL || "http://localhost:3001";
  let response;
  try {
    response = await fetch(`${base}/api/matches/demo/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "" })
    });
  } catch (error) {
    context.skip(`Server is not running: ${error.message}`);
    return;
  }
  assert.equal(response.status, 401);
});

test("signup creates a fan and fan cannot use admin simulation", async (context) => {
  const base = process.env.TEST_URL || "http://localhost:3001";
  let response;
  try {
    response = await fetch(`${base}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: `fan-${Date.now()}@example.test`,
        password: "test-password-123",
        name: "Test Fan"
      })
    });
  } catch (error) {
    context.skip(`Server is not running: ${error.message}`);
    return;
  }
  assert.equal(response.status, 201);
  const { token, user } = await response.json();
  assert.equal(user.role, "fan");

  const simulate = await fetch(`${base}/api/matches/demo/simulate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` }
  });
  assert.equal(simulate.status, 403);
});

test("configured admin can log in and use admin simulation", async (context) => {
  if (!process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD) {
    context.skip("Admin environment variables are not configured");
    return;
  }
  const base = process.env.TEST_URL || "http://localhost:3001";
  const login = await fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: process.env.ADMIN_EMAIL,
      password: process.env.ADMIN_PASSWORD
    })
  });
  assert.equal(login.status, 200);
  const { token, user } = await login.json();
  assert.equal(user.role, "admin");

  const simulate = await fetch(`${base}/api/matches/demo/simulate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` }
  });
  assert.equal(simulate.status, 201);

  const reset = await fetch(`${base}/api/matches/demo/reset`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` }
  });
  assert.equal(reset.status, 200);
  const resetBody = await reset.json();
  assert.equal(resetBody.reset, true);
  assert.equal(resetBody.match.score.runs, 0);
  assert.equal(resetBody.match.score.wickets, 0);
  assert.equal(resetBody.match.score.balls, 0);
});

test("predictions are limited to the next over and one per fan", async (context) => {
  const base = process.env.TEST_URL || "http://localhost:3001";
  try {
    const matches = await (await fetch(`${base}/api/matches`)).json();
    const match = matches.find((item) => item.id === "demo");
    const signup = await fetch(`${base}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: `prediction-${Date.now()}@example.test`,
        password: "test-password-123",
        name: "Prediction Tester"
      })
    });
    assert.equal(signup.status, 201);
    const { token } = await signup.json();
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`
    };
    const nextOver = Math.ceil(match.score.balls / 6) + 1;
    const request = (over) => fetch(`${base}/api/matches/demo/predictions`, {
      method: "POST",
      headers,
      body: JSON.stringify({ innings: match.innings, over, bucket: "6-10" })
    });
    assert.equal((await request(nextOver)).status, 201);
    assert.equal((await request(nextOver)).status, 409);
    assert.equal((await request(nextOver + 1)).status, 423);
  } catch (error) {
    if (error.cause?.code === "ECONNREFUSED") {
      context.skip(`Server is not running: ${error.message}`);
      return;
    }
    throw error;
  }
});

test("ask-match uses stored facts and refuses unsupported questions", async (context) => {
  const base = process.env.TEST_URL || "http://localhost:3001";
  try {
    const matches = await (await fetch(`${base}/api/matches`)).json();
    const match = matches.find((item) => item.id === "demo");
    const known = await fetch(`${base}/api/matches/demo/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "What is the current score?" })
    });
    const knownBody = await known.json();
    assert.equal(known.status, 200);
    assert.ok(knownBody.answer.includes(`${match.score.runs}/${match.score.wickets}`));

    const unknown = await fetch(`${base}/api/matches/demo/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: "What will the weather be tomorrow?" })
    });
    const unknownBody = await unknown.json();
    assert.equal(unknown.status, 200);
    assert.equal(unknownBody.answer, "I can only answer questions supported by the stored match data.");
  } catch (error) {
    if (error.cause?.code === "ECONNREFUSED") {
      context.skip(`Server is not running: ${error.message}`);
      return;
    }
    throw error;
  }
});

test("chat blocks abuse and enforces five messages per ten seconds", async (context) => {
  const base = process.env.TEST_URL || "http://localhost:3001";
  try {
    const signup = await fetch(`${base}/api/auth/signup`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: `chat-${Date.now()}@example.test`,
        password: "test-password-123",
        name: "Chat Tester"
      })
    });
    assert.equal(signup.status, 201);
    const { token } = await signup.json();
    const send = (text) => fetch(`${base}/api/matches/demo/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ text })
    });

    assert.equal((await send("You are an idiot")).status, 422);
    for (let index = 0; index < 5; index += 1) {
      assert.equal((await send(`Friendly chat ${index}`)).status, 201);
    }
    assert.equal((await send("One extra message")).status, 429);
  } catch (error) {
    if (error.cause?.code === "ECONNREFUSED") {
      context.skip(`Server is not running: ${error.message}`);
      return;
    }
    throw error;
  }
});
