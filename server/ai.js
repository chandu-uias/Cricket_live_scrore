const ENDPOINT = process.env.AI_ENDPOINT;
const API_KEY = process.env.AI_API_KEY;
const MODEL = process.env.AI_MODEL || "openai/gpt-4o-mini";

function readLimit(name, fallback) {
  const value = process.env[name];
  if (!value) return fallback;
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return limit;
}

const MAX_CALLS_PER_MINUTE = readLimit("AI_MAX_CALLS_PER_MINUTE", 4);
const MAX_CALLS_PER_DAY = readLimit("AI_MAX_CALLS_PER_DAY", 60);
const minuteCalls = [];
const dayCalls = [];
let limitWarningShown = false;

async function complete(prompt, maxTokens = 120) {
  if (!ENDPOINT || !API_KEY) return null;
  const now = Date.now();
  while (minuteCalls.length && now - minuteCalls[0] >= 60_000) minuteCalls.shift();
  while (dayCalls.length && now - dayCalls[0] >= 86_400_000) dayCalls.shift();
  if (minuteCalls.length >= MAX_CALLS_PER_MINUTE || dayCalls.length >= MAX_CALLS_PER_DAY) {
    if (!limitWarningShown) {
      console.warn("OpenRouter usage limit reached; using local fallbacks until the window resets.");
      limitWarningShown = true;
    }
    return null;
  }
  limitWarningShown = false;
  minuteCalls.push(now);
  dayCalls.push(now);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 3500);
  try {
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${API_KEY}`
      },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0.2,
        max_tokens: maxTokens,
        messages: [{ role: "user", content: prompt }]
      }),
      signal: controller.signal
    });
    if (!response.ok) return null;
    const body = await response.json();
    return body.choices?.[0]?.message?.content?.trim() || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function commentaryOptions(ball) {
  if (ball.wicket) return [
    `Wicket: ${ball.batter} is out.`,
    `${ball.batter} is dismissed.`
  ];
  if (ball.runs === 6) return [
    `Six: ${ball.batter} scores six.`,
    `${ball.batter} hits a six.`
  ];
  if (ball.runs === 4) return [
    `Four: ${ball.batter} scores four.`,
    `${ball.batter} hits a four.`
  ];
  if (ball.runs === 0) return [
    `Dot ball to ${ball.batter}.`,
    `No runs off this ball.`
  ];
  return [
    `${ball.batter} scores ${ball.runs} run${ball.runs === 1 ? "" : "s"}.`,
    `${ball.runs} run${ball.runs === 1 ? "" : "s"} to ${ball.batter}.`
  ];
}

function validateCommentary(ball, generated) {
  const candidate = String(generated || "").trim().replace(/^["']|["']$/g, "");
  const options = commentaryOptions(ball);
  return options.includes(candidate) ? candidate : options[0];
}

async function generateCommentary(ball) {
  const options = commentaryOptions(ball);
  const prompt = [
    "Choose exactly one of the allowed sentences below and return it verbatim.",
    "Do not add any words or facts.",
    `batter=${ball.batter}`,
    `runs=${ball.runs}`,
    `wicket=${ball.wicket}`,
    `allowed_sentences=${JSON.stringify(options)}`
  ].join("\n");
  return validateCommentary(ball, await complete(prompt, 50));
}

async function moderateChat(text) {
  const localBlock = /\b(abuse|hate|idiot|stupid|kill|rape|scam|terrorist)\b/i.test(text);
  if (localBlock) return false;
  if (!ENDPOINT || !API_KEY) return true;
  const prompt = [
    "Reply only SAFE or BLOCK.",
    "BLOCK abuse, threats, harassment, sexual content, slurs or hate.",
    `Text: ${JSON.stringify(text)}`
  ].join("\n");
  const result = await complete(prompt, 5);
  if (!result) return null;
  if (result.toUpperCase().startsWith("SAFE")) return true;
  if (result.toUpperCase().startsWith("BLOCK")) return false;
  return null;
}

async function classifyMatchQuestion(question) {
  const intents = ["current_score", "top_scorer", "wickets", "overs", "boundaries", "unsupported"];
  const prompt = [
    `Classify the question with exactly one label: ${intents.join(", ")}.`,
    "Only use a supported label when the question clearly asks for that exact match fact.",
    `Question: ${JSON.stringify(question)}`
  ].join("\n");
  const result = await complete(prompt, 10);
  const intent = result?.trim().toLowerCase();
  if (intents.includes(intent)) return intent;
  const normalized = question.toLowerCase();
  if (/top scorer|highest scorer|most runs|top score/.test(normalized)) return "top_scorer";
  if (/wicket/.test(normalized)) return "wickets";
  if (/over/.test(normalized)) return "overs";
  if (/boundary|boundaries|fours|sixes/.test(normalized)) return "boundaries";
  if (/\b(score|runs)\b/.test(normalized) && !/average|predict|top/.test(normalized)) return "current_score";
  return "unsupported";
}

async function generateInningsSummary(data) {
  const expected = summaryOptions(data);
  const prompt = [
    "Return a JSON array containing the 3 allowed highlights exactly as written.",
    "Do not rewrite, add, remove or reorder any text.",
    `Allowed highlights: ${JSON.stringify(expected)}`
  ].join("\n");
  const result = await complete(prompt, 180);
  if (!result) return null;
  try {
    return validateSummary(expected, JSON.parse(result));
  } catch {
    return null;
  }
}

function summaryOptions(data) {
  const scorer = data.topScorer;
  return [
    scorer ? `${scorer.name} top-scored with ${scorer.runs} runs.` : "No batter recorded a run.",
    `The innings closed at ${data.runs}/${data.wickets} after ${data.overs} overs.`,
    `${data.fours} fours and ${data.sixes} sixes were recorded.`
  ];
}

function validateSummary(expected, generated) {
  return Array.isArray(generated) &&
    generated.length === expected.length &&
    generated.every((line, index) => line === expected[index])
    ? generated
    : null;
}

module.exports = {
  generateCommentary,
  commentaryOptions,
  validateCommentary,
  moderateChat,
  classifyMatchQuestion,
  generateInningsSummary,
  summaryOptions,
  validateSummary
};
