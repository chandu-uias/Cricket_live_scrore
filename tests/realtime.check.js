require("dotenv").config();

const assert = require("node:assert/strict");
const { performance } = require("node:perf_hooks");
const WebSocket = require("ws");

const httpUrl = process.env.TEST_URL || "http://localhost:3001";
const wsUrl = httpUrl.replace(/^http/, "ws");

async function loginAdmin() {
  if (!process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD) {
    throw new Error("Set ADMIN_EMAIL and ADMIN_PASSWORD before running the realtime test");
  }
  const response = await fetch(`${httpUrl}/api/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: process.env.ADMIN_EMAIL,
      password: process.env.ADMIN_PASSWORD
    })
  });
  assert.equal(response.status, 200, "admin login should succeed");
  return (await response.json()).token;
}

function openSocket(since) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${wsUrl}/ws?matchId=demo&since=${since}`);
    const timeout = setTimeout(() => reject(new Error("WebSocket connection timed out")), 5000);
    socket.once("open", () => {
      clearTimeout(timeout);
      resolve(socket);
    });
    socket.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
}

async function latestSeq() {
  const response = await fetch(`${httpUrl}/api/matches/demo/balls?since=0`);
  assert.equal(response.status, 200);
  const { balls } = await response.json();
  return balls.at(-1)?.seq || 0;
}

async function verifyReplay(since) {
  const socket = await openSocket(since);
  try {
    const replayed = [];
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Replay did not deliver all expected balls")), 2000);
      socket.on("message", (payload) => {
        const packet = JSON.parse(payload.toString());
        if (packet.type !== "ball") return;
        replayed.push(packet.seq);
        if (replayed.length === 3) {
          clearTimeout(timeout);
          resolve();
        }
      });
    });
    assert.deepEqual(replayed, [since + 1, since + 2, since + 3], "replay is delivered in sequence order");
  } finally {
    socket.close();
  }
}

async function verifyLiveFanout(token, since) {
  const sockets = await Promise.all(Array.from({ length: 50 }, () => openSocket(since)));
  try {
    let expectedSeq;
    const receiveTimes = new Map();
    const clients = sockets.map((socket, index) => {
      const client = { pending: [], resolve: null, reject: null, timeout: null };
      client.promise = new Promise((resolve, reject) => {
        client.resolve = resolve;
        client.reject = reject;
        client.timeout = setTimeout(() => reject(new Error(`Client ${index} missed the test ball`)), 5000);
      });
      socket.on("message", (payload) => {
        const packet = JSON.parse(payload.toString());
        if (packet.type !== "ball") return;
        if (expectedSeq === undefined) {
          client.pending.push(packet);
          return;
        }
        if (packet.seq === expectedSeq) {
          receiveTimes.set(index, performance.now());
          clearTimeout(client.timeout);
          client.resolve();
        }
      });
      return client;
    });

    const startedAt = performance.now();
    const response = await fetch(`${httpUrl}/api/matches/demo/simulate`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(response.status, 201, "admin simulation should create a ball");
    expectedSeq = (await response.json()).seq;
    clients.forEach((client, index) => {
      if (client.pending.some((packet) => packet.seq === expectedSeq)) {
        receiveTimes.set(index, performance.now());
        clearTimeout(client.timeout);
        client.resolve();
      }
    });

    await Promise.all(clients.map((client) => client.promise));
    const worstLatency = Math.max(...receiveTimes.values()) - startedAt;
    assert.ok(worstLatency < 1000, `all clients should receive the ball within 1 s (observed ${worstLatency.toFixed(1)} ms)`);
    console.log(`PASS: 50 clients received seq ${expectedSeq} in ${worstLatency.toFixed(1)} ms`);
  } finally {
    sockets.forEach((socket) => socket.close());
  }
}

async function run() {
  const token = await loginAdmin();
  const currentSeq = await latestSeq();
  if (currentSeq < 3) throw new Error("At least three stored balls are required to test replay");
  await verifyReplay(currentSeq - 3);
  await verifyLiveFanout(token, currentSeq);
  console.log("PASS: replay ordering and measured live fan-out");
}

run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
