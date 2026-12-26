const ENDPOINT = process.env.AI_ENDPOINT;
const API_KEY = process.env.AI_API_KEY;
const MODEL = process.env.AI_MODEL || "openai/gpt-4o-mini";

async function complete(prompt, maxTokens = 120) {
  if (!ENDPOINT || !API_KEY) return null;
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

function fallbackCommentary(ball) {
  if (ball.wicket) return `Wicket! ${ball.batter} is out on the ${ball.ball}${ball.ball === 1 ? "st" : ball.ball === 2 ? "nd" : ball.ball === 3 ? "rd" : "th"} ball.`;
  if (ball.runs === 6) return "Sent deep into the stands - six runs!";
  if (ball.runs === 4) return "Finding the boundary with precision - four runs.";
  if (ball.runs === 0) return "A dot ball: the bowler wins this delivery.";
  return `${ball.runs} run${ball.runs === 1 ? "" : "s"} collected by ${ball.batter}.`;
}

async function generateCommentary(ball) {
  const prompt = [
    "Write exactly one energetic cricket commentary sentence.",
    "Use only these facts:",
    `batter=${ball.batter}`,
    `bowler=${ball.bowler}`,
    `runs=${ball.runs}`,
    `wicket=${ball.wicket}`,
    `over_ball=${ball.over}.${ball.ball}`,
    "Do not invent any other fact."
  ].join("\n");
  return (await complete(prompt, 50)) || fallbackCommentary(ball);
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
  const prompt = [
    "Write exactly 3 cricket highlights.",
    "Use only the supplied inning JSON.",
    "No extra facts, numbers or player names unless present in the JSON.",
    "Return one short highlight per line.",
    `Stored inning data: ${JSON.stringify(data)}`
  ].join("\n");
  const result = await complete(prompt, 180);
  if (!result) return null;
  return result.split(/\n+/).map((item) => item.replace(/^[-*\d.]+\s*/, "").trim()).filter(Boolean).slice(0, 3);
}

module.exports = { generateCommentary, moderateChat, classifyMatchQuestion, generateInningsSummary };
