const fs = require("fs");
const path = require("path");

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

function save() {
  fs.writeFileSync(file, JSON.stringify(data, null, 2));
}

module.exports = {
  data,
  save,
  reset() {
    data = initial();
    save();
  }
};
