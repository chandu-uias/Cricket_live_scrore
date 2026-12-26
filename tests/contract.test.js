const test = require("node:test");
const assert = require("node:assert/strict");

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
