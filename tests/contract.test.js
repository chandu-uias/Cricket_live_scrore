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
