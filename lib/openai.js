// Direct browser → OpenAI calls made with the user's own key.
//
// Only used on the bring-your-own-key path: the key goes straight from this
// device to OpenAI and never touches the site's server. The owner-funded coach
// path still runs through netlify/functions/coach.js instead.

export const DEFAULT_OPENAI_MODEL = "gpt-6-luna";

const DEFAULT_TIMEOUT_MS = 20000;

// A model lookup sends no prompt and doesn't require a billable generation.
export async function testApiKey(apiKey) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  let response;
  try {
    response = await fetch(`https://api.openai.com/v1/models/${DEFAULT_OPENAI_MODEL}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      cache: "no-store",
      signal: controller.signal,
    });
  } catch {
    throw new Error("Couldn’t reach OpenAI. Check your connection and try again.");
  } finally {
    clearTimeout(timer);
  }
  if (response.status === 403) throw new Error("Model lookup denied. Check the key’s Models read permission.");
  if (response.status === 429) throw new Error("OpenAI rate limited the check. Try again later.");
  if (!response.ok) throw new Error(errorMessage(response.status, null, DEFAULT_OPENAI_MODEL));
}

const USAGE_KEY = "tempo:ai-usage";

export function monthlyUsage() {
  const now = new Date();
  const month = `${now.getFullYear()}-${now.getMonth() + 1}`;
  const empty = { month, requests: 0, input: 0, output: 0, cost: 0 };
  try {
    const saved = JSON.parse(localStorage.getItem(USAGE_KEY));
    if (saved?.month === month && ["requests", "input", "output", "cost"].every(
      field => Number.isFinite(saved[field]) && saved[field] >= 0
    )) return saved;
  } catch { /* Storage can be disabled. */ }
  return empty;
}

export function clearAiUsage() {
  localStorage.removeItem(USAGE_KEY);
}

function recordUsage(usage) {
  const { input_tokens: input, output_tokens: output, input_tokens_details } = usage;
  const cached = input_tokens_details?.cached_tokens ?? 0;
  if (![input, output, cached].every(n => Number.isSafeInteger(n) && n >= 0) || cached > input) return;
  // Luna standard USD per million tokens, https://developers.openai.com/api/docs/pricing
  const long = input > 272000;
  const cost = ((input - cached) * 0.10 + cached * 0.01) * (long ? 2 : 1)
    + output * (long ? 0.75 : 0.50);
  const totals = monthlyUsage();
  totals.requests++;
  totals.input += input;
  totals.output += output;
  totals.cost += cost / 1_000_000;
  try {
    localStorage.setItem(USAGE_KEY, JSON.stringify(totals));
  } catch { /* Usage tracking must never block AI features. */ }
}

export async function postResponses(apiKey, body, { timeoutMs = DEFAULT_TIMEOUT_MS, what = "request" } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { "Authorization": `Bearer ${apiKey}`, "Content-Type": "application/json" },
      signal: controller.signal,
      body: JSON.stringify({
        ...(body.model === DEFAULT_OPENAI_MODEL ? { reasoning: { effort: "none" } } : {}),
        ...body,
        store: false,
      }),
    });
  } catch (err) {
    throw new Error(err?.name === "AbortError"
      ? `The ${what} timed out talking to OpenAI. Nothing was saved.`
      : "Couldn't reach OpenAI. Check your connection — the rest of Tempo still works.");
  } finally {
    clearTimeout(timer);
  }

  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error(errorMessage(response.status, payload, body.model));
  if (body.model === DEFAULT_OPENAI_MODEL && payload?.usage) recordUsage(payload.usage);
  return payload;
}

function errorMessage(status, payload, model) {
  const code = payload?.error?.code || payload?.error?.type || "";
  if (status === 401 || status === 403) {
    return "Your OpenAI key was rejected — it may be revoked or lack access. Update it in Settings.";
  }
  if (status === 429) {
    return "Your OpenAI account hit its rate limit or is out of credit. Nothing was saved.";
  }
  if (status === 404 || code === "model_not_found") {
    return `Your OpenAI account can't access the ${model} model. Nothing was saved.`;
  }
  if (status === 413) {
    return "That request was too large for OpenAI. Try again with a smaller image.";
  }
  if (status >= 500) {
    return "OpenAI is temporarily unavailable. Nothing was saved.";
  }
  return "The request to OpenAI failed. Nothing was saved.";
}

// Pull the assistant text out of a /v1/responses payload.
export function extractOutputText(payload) {
  if (typeof payload?.output_text === "string") return payload.output_text;
  const chunks = [];
  for (const item of payload?.output || []) {
    for (const content of item.content || []) {
      if (typeof content.text === "string") chunks.push(content.text);
    }
  }
  return chunks.join("");
}

// Parse a strict-schema JSON reply, with the same failure wording everywhere.
export function parseJsonReply(payload, what = "result") {
  const text = extractOutputText(payload);
  if (!text) throw new Error(`OpenAI returned no ${what}. Nothing was saved.`);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`OpenAI returned an unreadable ${what}. Nothing was saved.`);
  }
}
