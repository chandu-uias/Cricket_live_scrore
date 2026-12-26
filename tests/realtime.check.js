const WebSocket = require("ws");

const url = process.env.TEST_URL || "ws://localhost:3001";
const clients = [];
const matches = new Map();

async function run() {
  await Promise.all(Array.from({ length: 50 }, (_, index) => new Promise((resolve, reject) => {
    const socket = new WebSocket(`${url}/ws?matchId=demo&since=0`);
    const timeout = setTimeout(() => reject(new Error(`Client ${index} timed out`)), 5000);
    socket.on("open", () => {
      matches.set(index, socket);
      resolve();
    });
    socket.on("error", reject);
  }).catch((error) => { throw error; })));

  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("No live ball reached all 50 clients")), 5000);
    let remaining = 50;
    for (const socket of matches.values()) {
      socket.once("message", (payload) => {
        const packet = JSON.parse(payload.toString());
        if (packet.type === "ball") {
          remaining -= 1;
          if (remaining === 0) {
            clearTimeout(timeout);
            resolve();
          }
        }
      });
    }
  });

  matches.forEach((socket) => socket.close());
  console.log("PASS: 50 WebSocket clients received live or replay data");
}

run().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
