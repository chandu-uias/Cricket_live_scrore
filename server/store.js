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
      status: "live"
    }],
    balls: [],
    predictions: [],
    chat: []
  };
}

let data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : initial();
let pg = null;

async function save() {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
  if (pg) {
    await pg.query(
      `INSERT INTO krikbuzz_state(id, state, updated_at)
       VALUES (1, $1::jsonb, NOW())
       ON CONFLICT (id) DO UPDATE SET state = EXCLUDED.state, updated_at = NOW()`,
      [JSON.stringify(data)]
    );
  }
}

async function init() {
  if (!process.env.DATABASE_URL) return;
  pg = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.PGSSL === "false" ? false : process.env.NODE_ENV === "production" ? { rejectUnauthorized: false } : false
  });
  await pg.query(`
    CREATE TABLE IF NOT EXISTS krikbuzz_state (
      id INTEGER PRIMARY KEY,
      state JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  const result = await pg.query("SELECT state FROM krikbuzz_state WHERE id = 1");
  if (result.rows.length) data = result.rows[0].state;
  else await save();
}

module.exports = {
  data,
  save,
  init,
  reset() {
    data = initial();
    save();
  }
};
