import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ProviderError,
  buildFullAnalysisPrompt,
  extractScore,
  formatResumeForPrompt,
  listModels,
  reviewResume,
  selectModels,
  splitResponse,
} from "../../site/llm.js";

const KEY = "sk-proj-SECRET123456";

/** A fetch stand-in that replays responses and records requests. */
function fakeFetch(...replies) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, ...init, body: init.body && JSON.parse(init.body) });
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    const { status = 200, body = {} } = reply;
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  };
  return { fetch, calls };
}

const openaiReply = (content, finish_reason = "stop") => ({
  body: {
    choices: [{ message: { content }, finish_reason }],
    usage: { prompt_tokens: 12, completion_tokens: 34 },
  },
});

test("prompt formatting keeps every section, even over the limit", () => {
  const resume = `Experience\n${"Built APIs.\n".repeat(1000)}Skills\nPython, SQL`;
  assert.match(formatResumeForPrompt(resume), /^## Experience\n[\s\S]*\n\n## Skills\nPython, SQL$/);
  const short = formatResumeForPrompt(resume, 300);
  assert.ok(short.length <= 300);
  assert.match(short, /Python, SQL/);
});

test("the prompt carries the call-time date and the delimiter heading", () => {
  const { system, user } = buildFullAnalysisPrompt("Skills\nSQL", new Date(2026, 0, 5));
  assert.match(system, /^It is 2026-01-05 and /);
  assert.match(system, /exactly once: ## Optimized Resume\n/);
  assert.equal(user, "Skills\nSQL");
});

test("OpenAI menu drops non-chat and low-cap models and puts the preferred model first", () => {
  const usable = ["gpt-5.4", "gpt-5.4-mini", "gpt-4.1", "gpt-4o", "o3", "o4-mini", "gpt-6"];
  const rejected = [
    "text-embedding-3-large", "whisper-1", "dall-e-3", "tts-1", "gpt-4o-mini-tts",
    "omni-moderation-latest", "gpt-realtime", "gpt-4o-realtime-preview", "gpt-audio",
    "gpt-4o-transcribe", "gpt-image-1", "gpt-4o-search-preview", "gpt-5-search-api",
    "gpt-5.1-codex", "gpt-5-pro", "gpt-5-pro-2025-10-06", "o1-pro", "o3-deep-research",
    "gpt-3.5-turbo", "gpt-3.5-turbo-instruct", "gpt-4", "gpt-4-0613", "gpt-4-0314", "gpt-4-32k",
    "gpt-4-turbo", "gpt-4-turbo-preview", "gpt-4-1106-preview", "gpt-4o-2024-05-13",
    "o1-mini", "o1-preview", "babbage-002", "sora-2", "ft:gpt-4o:me::1",
  ];
  const entries = [...rejected, ...usable].map((id, index) => ({ id, created: index }));
  assert.deepEqual(selectModels("openai", entries), [
    "gpt-5.4", "gpt-6", "o4-mini", "o3", "gpt-4o", "gpt-4.1", "gpt-5.4-mini",
  ]);
});

test("a dated snapshot is listed only when its alias is not", () => {
  const entries = ["gpt-5.4", "gpt-5.4-2026-03-05", "gpt-4.1-2025-04-14"].map((id) => ({ id }));
  assert.deepEqual(selectModels("openai", entries), ["gpt-5.4", "gpt-4.1-2025-04-14"]);
});

test("Anthropic menu drops Claude 3 and older", () => {
  const entries = [
    { id: "claude-3-haiku-20240307" }, { id: "claude-3-5-sonnet-20241022" },
    { id: "claude-3-7-sonnet-20250219" }, { id: "claude-2.1" }, { id: "claude-instant-1.2" },
    { id: "claude-haiku-4-5-20251001", created_at: "2025-10-15T00:00:00Z" },
    { id: "claude-sonnet-4-6", created_at: "2026-02-17T00:00:00Z" },
    { id: "claude-opus-4-6", created_at: "2026-02-04T00:00:00Z" },
  ];
  assert.deepEqual(selectModels("anthropic", entries), [
    "claude-opus-4-6", "claude-sonnet-4-6", "claude-haiku-4-5-20251001",
  ]);
});

test("OpenAI discovery sends the key in a header only", async () => {
  const { fetch, calls } = fakeFetch({ body: { data: [{ id: "gpt-5.4" }] } });
  assert.deepEqual(await listModels("openai", { apiKey: ` ${KEY}\n`, fetch }), ["gpt-5.4"]);
  assert.equal(calls[0].url, "https://api.openai.com/v1/models");
  assert.equal(calls[0].headers.Authorization, `Bearer ${KEY}`);
  assert.equal(calls[0].credentials, "omit");
});

test("Anthropic discovery follows pagination, up to a cap", async () => {
  const page = (id, more) => ({ body: { data: [{ id }], has_more: more, last_id: id } });
  const two = fakeFetch(page("claude-opus-4-6", true), page("claude-sonnet-4-6", false));
  assert.equal((await listModels("anthropic", { apiKey: KEY, fetch: two.fetch })).length, 2);
  assert.match(two.calls[1].url, /after_id=claude-opus-4-6$/);
  assert.equal(two.calls[0].headers["x-api-key"], KEY);
  assert.equal(two.calls[0].headers["anthropic-version"], "2023-06-01");
  assert.equal(two.calls[0].headers["anthropic-dangerous-direct-browser-access"], "true");

  const endless = fakeFetch(...Array.from({ length: 50 }, (_, i) => page(`claude-x-${i}`, true)));
  await listModels("anthropic", { apiKey: KEY, fetch: endless.fetch });
  assert.equal(endless.calls.length, 5);
});

test("OpenAI review request and response", async () => {
  const { fetch, calls } = fakeFetch(
    openaiReply("**ATS score: 74/100**\nFine.\n\n## Optimized Resume\n# Jane"),
  );
  const review = await reviewResume("openai", {
    apiKey: KEY, model: "gpt-5.4", resumeText: "Skills\nSQL", fetch,
  });
  const { body } = calls[0];
  assert.equal(calls[0].url, "https://api.openai.com/v1/chat/completions");
  assert.equal(body.max_completion_tokens, 16384);
  assert.ok(!("temperature" in body) && !("max_tokens" in body));
  assert.deepEqual(body.messages.map(({ role }) => role), ["system", "user"]);
  assert.deepEqual(review, {
    model: "gpt-5.4",
    usage: { input: 12, output: 34 },
    critique: "**ATS score: 74/100**\nFine.",
    optimized: "# Jane",
    score: 74,
  });
});

test("Anthropic review joins every text block", async () => {
  const { fetch, calls } = fakeFetch({
    body: {
      stop_reason: "end_turn",
      content: [
        { type: "thinking", thinking: "hidden" },
        { type: "text", text: "Critique." },
        { type: "text", text: "## Optimized Resume\n# Jane" },
      ],
    },
  });
  const review = await reviewResume("anthropic", {
    apiKey: KEY, model: "claude-opus-4-6", resumeText: "Resume", fetch,
  });
  assert.equal(calls[0].url, "https://api.anthropic.com/v1/messages");
  assert.equal(calls[0].body.max_tokens, 16384);
  assert.equal(review.critique, "Critique.");
  assert.equal(review.optimized, "# Jane");
});

test("truncated and empty replies are errors", async () => {
  const cases = [
    ["openai", openaiReply("Partial", "length"), /truncated/],
    ["openai", openaiReply("  "), /empty/],
    ["openai", openaiReply(null), /empty/],
    ["openai", { body: { choices: [] } }, /no choices/],
    ["anthropic", { body: { stop_reason: "max_tokens", content: [{ type: "text", text: "P" }] } }, /truncated/],
    ["anthropic", { body: { stop_reason: "end_turn", content: [] } }, /empty/],
    ["openai", { body: "<html>" }, /unreadable/],
  ];
  for (const [provider, reply, expected] of cases) {
    const { fetch } = fakeFetch(reply);
    await assert.rejects(
      reviewResume(provider, { apiKey: KEY, model: "m", resumeText: "Resume", fetch }),
      (error) => error instanceof ProviderError && expected.test(error.message),
    );
  }
});

test("errors never contain the API key", async () => {
  const echo = (status) => ({ status, body: { error: { message: `Bad key ${KEY}, sk-pro***3456` } } });
  const network = new TypeError(`Failed to fetch with ${KEY}`);
  for (const provider of ["openai", "anthropic"]) {
    for (const reply of [echo(400), echo(401), echo(403), echo(429), echo(500), network]) {
      const { fetch } = fakeFetch(reply);
      await assert.rejects(listModels(provider, { apiKey: KEY, fetch }), (error) => {
        assert.ok(error instanceof ProviderError);
        assert.doesNotMatch(`${error.message}${error.stack}${error.cause}`, /SECRET|3456/);
        return true;
      });
    }
  }
  await assert.rejects(listModels("openai", { apiKey: `${KEY} é` }), (error) => {
    assert.doesNotMatch(error.message, /SECRET/);
    return true;
  });
  await assert.rejects(listModels("openai", { apiKey: "  " }), /Enter your OpenAI API key/);
});

test("cancelling surfaces as AbortError", async () => {
  const { fetch } = fakeFetch(new DOMException("Aborted", "AbortError"));
  await assert.rejects(listModels("openai", { apiKey: KEY, fetch }), { name: "AbortError" });
});

test("splitResponse accepts common variants of the heading", () => {
  for (const heading of [
    "## Optimized Resume", "# optimized resume", "### 2. ATS-Optimised Resume:",
    "**Optimized Resume**", "**Optimized Resume:**", "## **Optimized Resume**",
    "## Part 2: Optimized Resume", "## ATS Optimized Resume (Markdown) ##",
  ]) {
    assert.deepEqual(
      splitResponse(`Critique.\n\n---\n\n${heading}\n\n# Jane\n\n## Skills\nSQL`),
      { critique: "Critique.", optimized: "# Jane\n\n## Skills\nSQL" },
      heading,
    );
  }
});

test("splitResponse removes code fences around the resume or the reply", () => {
  const parts = { critique: "Good.", optimized: "# Jane\n- Led" };
  assert.deepEqual(splitResponse("Good.\n## Optimized Resume\n```markdown\n# Jane\n- Led\n```"), parts);
  assert.deepEqual(splitResponse("```md\nGood.\n## Optimized Resume\n# Jane\n- Led\n```"), parts);
  assert.deepEqual(splitResponse("Good.\n## Optimized Resume\n```\n# Jane\n- Led\n```\n\nNote."), {
    ...parts, critique: "Good.\n\nNote.",
  });
});

test("splitResponse falls back to the full reply", () => {
  for (const reply of [
    "Only a critique.",
    "Critique.\n\n## Optimized Resume\n",
    "Your optimized resume is below.\n# Jane",
    "## Optimized Resume tips\n- Be brief",
  ]) {
    assert.deepEqual(splitResponse(reply), { critique: reply.trim(), optimized: null });
  }
});

test("extractScore", () => {
  assert.equal(extractScore("**ATS score: 74/100**"), 74);
  assert.equal(extractScore("Score: **82** / 100"), 82);
  assert.equal(extractScore("I give it 100 out of 100."), 100);
  assert.equal(extractScore("Cut 40% of 1000 words; 5/1000"), null);
  assert.equal(extractScore("No number"), null);
});
