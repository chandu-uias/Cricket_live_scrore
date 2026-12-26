const MAX_INNINGS_BALLS = 20 * 6;

function nextPredictionOver(legalBalls) {
  return Math.ceil(legalBalls / 6) + 1;
}

function inningsComplete(legalBalls, wickets) {
  return legalBalls >= MAX_INNINGS_BALLS || wickets >= 10;
}

module.exports = { MAX_INNINGS_BALLS, nextPredictionOver, inningsComplete };
