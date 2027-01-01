import assert from "node:assert/strict";
import { DEFAULT_OPENAI_MODEL, monthlyUsage, postResponses, testApiKey } from "../lib/openai.js";
import { clearStorage } from "../storage.js";

const data = new Map();
globalThis.localStorage = {
  getItem: key => data.get(key) ?? null,
  setItem: (key, value) => data.set(key, value),
  removeItem: key => data.delete(key),
};
assert.equal(DEFAULT_OPENAI_MODEL, "gpt-6-luna");
let status = 200;
globalThis.fetch = async (url, init) => {
  assert.equal(url, "https://api.openai.com/v1/models/gpt-6-luna");
  assert.equal(init.headers.Authorization, "Bearer mock");
  assert.equal(init.body, undefined);
  assert.equal(init.cache, "no-store");
  return Response.json({}, { status });
};
await testApiKey("mock");
status = 401;
await assert.rejects(testApiKey("mock"), /rejected/);
status = 403;
await assert.rejects(testApiKey("mock"), /permission/);
assert.equal(data.size, 0);

const request = () => postResponses("mock", { model: DEFAULT_OPENAI_MODEL, input: "private" });
let usage = { input_tokens: 3000, input_tokens_details: { cached_tokens: 1000 }, output_tokens: 800 };
globalThis.fetch = async () => Response.json({ usage });
const { month } = monthlyUsage();
await request();
assert.deepEqual(monthlyUsage(), { month, requests: 1, input: 3000, output: 800, cost: 0.00061 });
assert.doesNotMatch(JSON.stringify([...data]), /mock|private/);
usage = { input_tokens: 1000, output_tokens: 200 };
await request();
assert.equal(monthlyUsage().requests, 2);
assert.equal(monthlyUsage().cost.toFixed(5), "0.00081");
const [key] = data.keys();
data.set(key, JSON.stringify({ ...monthlyUsage(), month: "2000-1" }));
assert.equal(monthlyUsage().requests, 0);
await request();
assert.equal(monthlyUsage().requests, 1);
clearStorage();
assert.equal(data.size, 0);
usage = undefined;
await request();
assert.equal(data.size, 0);
usage = { input_tokens: 400000, output_tokens: 1000 };
await request();
assert.equal(monthlyUsage().cost.toFixed(5), "0.08075");
localStorage.setItem = () => { throw new Error("Storage full"); };
assert.deepEqual((await request()).usage, usage);
console.log("PASS: key checks, monthly Luna estimates, privacy, reset and storage failures");
