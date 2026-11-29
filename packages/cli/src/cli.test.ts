import { test } from "node:test";
import assert from "node:assert/strict";
import { openAiClient } from "./openai-client.js";

test("openAiClient streams text and usage from an SSE body", async () => {
  const sse = ['data: {"choices":[{"delta":{"content":"he"}}]}', 'data: {"choices":[{"delta":{"content":"llo"},"finish_reason":"stop"}]}', 'data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":2}}', "data: [DONE]", ""].join("\n");
  const c = openAiClient({ baseUrl: "http://x/v1", fetchImpl: (async () => new Response(sse)) as typeof fetch });
  const ev = [];
  for await (const e of c.stream({ messages: [{ id: "1", role: "user", content: "hi", createdAt: "" }], tools: [], model: "m" })) ev.push(e);
  assert.equal(ev.filter((e) => e.type === "text-delta").map((e: any) => e.text).join(""), "hello");
  assert.deepEqual(ev.find((e) => e.type === "usage"), { type: "usage", inputTokens: 5, outputTokens: 2 });
  assert.equal(ev.at(-1)?.type, "done");
});

test("openAiClient reports an HTTP error as an error event", async () => {
  const c = openAiClient({ baseUrl: "http://x/v1", fetchImpl: (async () => new Response("nope", { status: 401 })) as typeof fetch });
  const ev = [];
  for await (const e of c.stream({ messages: [], tools: [], model: "m" })) ev.push(e);
  assert.equal(ev[0]?.type, "error");
});


test("0.3.4: a short follow-up like 'yes, go ahead' is not taken as the task", async () => {
  const { lastUserPrompt, isFollowUp } = await import("./hook.js");
  const line = (t: string) => JSON.stringify({ type: "user", message: { role: "user", content: t } });
  const tr = [line("Make slugify collapse runs of spaces into one dash"), JSON.stringify({ type: "assistant", message: { role: "assistant", content: "Plan..." } }), line("yes, go ahead")].join("\n");
  assert.match(lastUserPrompt(tr), /^Make slugify collapse runs of spaces into one dash/);
  assert.match(lastUserPrompt(tr), /Follow-up from the user: yes, go ahead/);
  assert.equal(isFollowUp("Now also handle tabs the same way"), false);
  assert.equal(lastUserPrompt([line("Fix the parser"), line("Now also handle tabs")].join("\n")), "Now also handle tabs");
});

test("0.3.5: an endpoint that answers 200 'OK' (a retired API) is an error, not an empty answer", async () => {
  const c = openAiClient({ baseUrl: "http://x/v1", fetchImpl: (async () => new Response("OK")) as typeof fetch });
  const evs: any[] = [];
  for await (const e of c.stream({ model: "m", messages: [] } as any)) evs.push(e);
  assert.equal(evs[0]?.type, "error");
  assert.match(evs[0]?.message ?? "", /did not answer like an OpenAI-compatible chat API/);
});
