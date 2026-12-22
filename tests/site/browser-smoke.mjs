/**
 * End-to-end check of the static site in headless Chromium, with no npm dependencies.
 *
 *   node tests/site/browser-smoke.mjs [screenshot-folder]
 *
 * It serves site/ on a random port, drives the page over the DevTools protocol and stops both on
 * exit. Provider APIs are faked in the browser's network layer, so no key is needed and the
 * page's own fetch calls and Content-Security-Policy are still exercised. The PDF and DOCX steps
 * download the pinned readers from jsDelivr. Set CHROME to use a specific browser binary.
 */

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { crc32 } from "node:zlib";
import { SAMPLE_RESUME } from "../../site/sample.js";

const SITE = join(import.meta.dirname, "../../site");
const BASE = "/ats-resume-checker/"; // GitHub Pages serves the site under the repository name
const KEY = "sk-proj-SMOKETESTKEY0123456789";
const screenshots = process.argv[2];

const browser = [process.env.CHROME, "chromium", "google-chrome", "chromium-browser"].find(
  (name) => name && spawnSync(name, ["--version"]).status === 0,
);
if (!browser) {
  console.log("SKIP: no Chromium or Chrome found (set CHROME)");
  process.exit(0);
}

const work = mkdtempSync(join(tmpdir(), "ats-smoke-"));
if (screenshots) mkdirSync(screenshots, { recursive: true });

// --- Static server ---------------------------------------------------------------------------

const TYPES = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml",
};
const server = createServer((request, response) => {
  const { pathname } = new URL(request.url, "http://localhost");
  const path = normalize(join(SITE, pathname.slice(BASE.length) || "index.html"));
  try {
    if (!pathname.startsWith(BASE) || !path.startsWith(SITE)) throw new Error("outside the site");
    const body = readFileSync(path);
    response.writeHead(200, { "Content-Type": TYPES[extname(path)] ?? "text/plain" }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}${BASE}`;

// --- DevTools protocol -----------------------------------------------------------------------

const chrome = spawn(browser, [
  "--headless=new", "--hide-scrollbars", "--disable-gpu", "--no-first-run", "--remote-debugging-port=0",
  `--user-data-dir=${join(work, "profile")}`, ...(process.env.CI ? ["--no-sandbox"] : []),
  "about:blank",
], { stdio: ["ignore", "ignore", "pipe"] });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function connect() {
  const endpoint = await new Promise((resolve, reject) => {
    let log = "";
    chrome.stderr.on("data", (chunk) => {
      log += chunk;
      const match = /DevTools listening on (ws:\S+)/.exec(log);
      if (match) resolve(match[1]);
    });
    chrome.on("exit", () => reject(new Error(`The browser exited early:\n${log}`)));
  });
  const socket = new WebSocket(endpoint);
  await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
  const pending = new Map();
  const listeners = [];
  let id = 0;
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      const { resolve, reject } = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    } else {
      for (const listener of listeners) listener(message);
    }
  });
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      id += 1;
      pending.set(id, { resolve, reject });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  return { send, on: (listener) => listeners.push(listener) };
}

// --- Fake provider APIs ----------------------------------------------------------------------

const OPTIMIZED = `# Jane Doe
jane.doe@example.com | (555) 010-0142 | [linkedin.com/in/jane-doe](https://linkedin.com/in/jane-doe) | Austin, TX

## Professional Summary
Product analyst who turns product usage data into roadmap decisions for B2B SaaS teams.

## Experience
**Senior Product Analyst, Larkspur Analytics** | Mar 2022 - Present
- Led pricing page experiments that increased trial conversion by 18%.
- Built a self-serve library of KPI dashboards used by 40 employees across sales and support.
- Streamlined event tracking for the web and mobile products. [add metric: hours saved]
- Developed a weekly product health review for leadership.
- Mentored junior analysts on experiment design. [add team size]

**Product Analyst, Bramble Health** | Jun 2019 - Feb 2022
- Launched an early warning model that reduced monthly churn by 12%.
- Managed quarterly roadmap reviews with engineering and design leads.
- Designed onboarding surveys and combined the answers with usage data.

## Education
**B.S. Statistics, University of Texas at Austin** | 2019

## Skills
SQL, Python, dbt, Looker, Amplitude, A/B testing, cohort analysis, stakeholder communication

## Certifications
Google Data Analytics Professional Certificate | 2021
${"- Improved reporting accuracy and documented the result for the wider team.\n".repeat(20)}`;

const CRITIQUE = `**ATS score: 74/100**

### Critique
- **Contact info.** Email and phone are present, but there is no LinkedIn URL.
- **Section structure.** Your work history sits under "Career Journey", which most parsers will not map to Experience.
- **Action verbs.** Strong and varied: led, built, launched, streamlined.
- **Quantifiable results.** Only 3 bullets carry a number.

### Next steps
1. Rename "Career Journey" to "Experience".
2. Add your LinkedIn URL to the header line.
3. Replace the unusual ◆ separators with plain "|".

<img src=x onerror="window.pwned = 1"> <script>window.pwned = 1</script> [link](javascript:window.pwned=1)`;

const api = { calls: [], delay: 0, status: 200, heading: true };

function fakeApi({ url: target, method, headers, postData }) {
  const { host, pathname } = new URL(target);
  api.calls.push({ host, pathname, method, headers, body: postData && JSON.parse(postData) });
  if (api.status !== 200) {
    return [api.status, { error: { message: `Incorrect API key provided: ${KEY}` } }];
  }
  const text = api.heading ? `${CRITIQUE}\n\n## Optimized Resume\n${OPTIMIZED}` : CRITIQUE;
  if (host === "api.openai.com" && pathname === "/v1/models") {
    const ids = ["gpt-3.5-turbo", "gpt-4-0613", "whisper-1", "gpt-5.4-mini", "gpt-5.4", "gpt-6"];
    return [200, { data: ids.map((id, created) => ({ id, created })) }];
  }
  if (host === "api.openai.com") {
    return [200, {
      choices: [{ message: { content: text }, finish_reason: "stop" }],
      usage: { prompt_tokens: 2140, completion_tokens: 1310 },
    }];
  }
  if (pathname === "/v1/models") {
    const ids = ["claude-opus-4-6", "claude-sonnet-4-6", "claude-3-haiku-20240307"];
    return [200, { data: ids.map((id) => ({ id })), has_more: false }];
  }
  return [200, { stop_reason: "end_turn", content: [{ type: "text", text }], usage: {} }];
}

// --- A minimal DOCX --------------------------------------------------------------------------

function zip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    header.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(offset, 42);
    local.push(header, Buffer.from(name), data);
    central.push(entry, Buffer.from(name));
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

const paragraphs = (text) =>
  text.trim().split("\n").map((line) => `<w:p><w:r><w:t>${line}</w:t></w:r></w:p>`).join("");

// --- The scenario ----------------------------------------------------------------------------

async function scenario() {
  const { send, on } = await connect();
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);

  const problems = [];
  const requests = [];
  on(({ method, params }) => {
    if (method === "Runtime.exceptionThrown") {
      problems.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    } else if (method === "Runtime.consoleAPICalled" && ["error", "warning"].includes(params.type)) {
      problems.push(params.args.map(({ value, description }) => value ?? description).join(" "));
    } else if (method === "Log.entryAdded" && ["error", "warning"].includes(params.entry.level)) {
      problems.push(`${params.entry.text} ${params.entry.url ?? ""}`);
    } else if (method === "Network.requestWillBeSent") {
      requests.push(params.request.url);
    } else if (method === "Fetch.requestPaused") {
      const cors = [{ name: "Access-Control-Allow-Origin", value: "*" }];
      if (params.request.method === "OPTIONS") {
        cors.push({ name: "Access-Control-Allow-Headers", value: "*, authorization" });
        page("Fetch.fulfillRequest", { requestId: params.requestId, responseCode: 204, responseHeaders: cors });
        return;
      }
      const [responseCode, body] = fakeApi(params.request);
      setTimeout(() => page("Fetch.fulfillRequest", {
        requestId: params.requestId, responseCode, responseHeaders: cors,
        body: Buffer.from(JSON.stringify(body)).toString("base64"),
      }).catch(() => {}), api.delay); // a cancelled request can no longer be answered
    }
  });

  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await page("Runtime.evaluate", {
      expression, awaitPromise: true, returnByValue: true, userGesture: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? expression);
    return result.value;
  };
  const text = (selector) => evaluate(`document.querySelector(${JSON.stringify(selector)}).innerText`);
  const score = () => evaluate("document.querySelector('#gaugeNum').textContent"); // SVG: no innerText
  const visible = (selector) =>
    evaluate(`Boolean(document.querySelector(${JSON.stringify(selector)})?.checkVisibility())`);
  const until = async (expression, label = expression) => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (await evaluate(expression)) return;
      await sleep(100);
    }
    throw new Error(`Timed out: ${label}`);
  };
  /** Click like a user: the element must be visible, enabled and not covered. */
  const click = async (selector) => {
    const point = await evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      element.scrollIntoView({ block: "center" });
      const box = element.getBoundingClientRect();
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
      const hit = document.elementFromPoint(x, y);
      return !element.disabled && (element.contains(hit)) ? { x, y } : null;
    })()`);
    assert.ok(point, `${selector} cannot be clicked`);
    for (const type of ["mousePressed", "mouseReleased"]) {
      await page("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 });
    }
  };
  const type = async (selector, value) => {
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).select()`);
    await page("Input.insertText", { text: value });
  };
  const upload = async (path) => {
    const { root } = await page("DOM.getDocument");
    const { nodeId } = await page("DOM.querySelector", { nodeId: root.nodeId, selector: "#fileInput" });
    await page("DOM.setFileInputFiles", { nodeId, files: [path] });
    await until("!document.querySelector('#drop').ariaBusy", `reading ${path}`);
  };
  const viewport = (width, height, mobile = false) =>
    page("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
  const scheme = (value) =>
    page("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value }] });
  const noOverflow = async (label) =>
    assert.ok(
      await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"),
      `${label}: the page scrolls sideways`,
    );
  const shoot = async (name) => {
    await noOverflow(name);
    if (!screenshots) return;
    await sleep(600); // let the gauge finish
    const { data } = await page("Page.captureScreenshot", { captureBeyondViewport: true });
    writeFileSync(join(screenshots, `${name}.png`), Buffer.from(data, "base64"));
  };
  const step = async (name, check) => {
    await check();
    assert.deepEqual(problems, [], `console problems during: ${name}`);
    console.log(`ok - ${name}`);
  };

  for (const domain of ["Page", "Runtime", "Log", "Network", "DOM"]) await page(`${domain}.enable`);
  await page("Fetch.enable", {
    patterns: ["https://api.openai.com/*", "https://api.anthropic.com/*"].map((urlPattern) => ({ urlPattern })),
  });
  await page("Emulation.setFocusEmulationEnabled", { enabled: true });
  await send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: work });
  await send("Browser.grantPermissions", {
    permissions: ["clipboardReadWrite", "clipboardSanitizedWrite"], origin: new URL(url).origin,
  });
  await viewport(1280, 900);
  await scheme("light");
  await page("Page.navigate", { url });
  await until("document.readyState === 'complete' && document.querySelectorAll('.chk').length === 7");

  await step("first visit shows the empty state", async () => {
    assert.ok(await visible("#sampleBtn"));
    assert.ok(!(await visible("#fields")));
    assert.match(await text(".privacy"), /100% client-side — your resume and API key stay in your browser/);
    await shoot("01-empty-light");
  });

  await step("the sample resume is scored without a request to any other site", async () => {
    await click("#sampleBtn");
    assert.equal(await score(), "78");
    assert.equal(await text("#scoreStat"), "3 pass · 4 to fix");
    assert.match(await text("#scoreSub"), /22 pts recoverable\n.* ms · 0 network calls/);
    assert.match(await text("#chips"), /Summary[\s\S]*Experience not found/);
    assert.equal(await evaluate("document.querySelectorAll('.chk[open]').length"), 1);
    await click(".chk:nth-child(1) summary");
    assert.match(await text(".chk:nth-child(1)"), /OK[\s\S]*WARN[\s\S]*FIX/i);
    assert.ok(requests.every((request) => request.startsWith(url)), "only same-origin requests");
    await shoot("02-sample-light");
  });

  await step("AI mode explains what is missing", async () => {
    await click('[data-mode="ai"]');
    await click("#runBtn");
    assert.match(await text("#aiError"), /Enter your OpenAI API key first/);
    assert.equal(await evaluate("document.activeElement.id"), "apiKey");
    assert.equal(api.calls.length, 0);
  });

  await step("a pasted key lists live models, without legacy ones", async () => {
    await type("#apiKey", KEY);
    await until("document.querySelector('#modelHint').textContent.includes('live')");
    assert.deepEqual(
      await evaluate("[...document.querySelectorAll('#model option')].map((option) => option.value)"),
      ["gpt-5.4", "gpt-6", "gpt-5.4-mini"],
    );
    assert.match(await text("#keyHint"), /Key accepted · held in memory only/);
  });

  await step("a review can be cancelled", async () => {
    api.delay = 60_000;
    await click("#runBtn");
    await until("document.querySelector('#runBtn').textContent === 'Cancel'");
    assert.ok(await visible("#aiBusy"));
    await click("#runBtn");
    await until("document.querySelector('#runBtn').textContent === 'Run review'");
    assert.ok(!(await visible("#aiError")));
    api.delay = 0;
  });

  await step("OpenAI review: critique is rendered safely", async () => {
    await click("#runBtn");
    await until("document.querySelector('#panel-crit').checkVisibility()");
    const { host, pathname, headers, body } = api.calls.at(-1);
    assert.equal(host + pathname, "api.openai.com/v1/chat/completions");
    assert.equal(headers.Authorization, `Bearer ${KEY}`);
    assert.equal(body.max_completion_tokens, 16384);
    assert.ok(!("temperature" in body));
    assert.equal(await evaluate("document.querySelector('#duoAi').textContent"), "74");
    assert.match(await text("#critique"), /<img src=x onerror/);
    assert.equal(await evaluate("document.querySelectorAll('#critique :is(img, script, a)').length"), 0);
    assert.equal(await evaluate("typeof window.pwned"), "undefined");
    assert.match(await text("#sent"), /api\.openai\.com and nowhere else · 2,140 tokens in, 1,310 out/);
    await shoot("03-critique-light");
  });

  await step("optimized resume: preview, raw Markdown, re-score, copy and download", async () => {
    await click("#tab-opt");
    assert.ok(await visible("#viewPreview"));
    assert.equal(await evaluate("document.querySelector('#viewPreview h1').textContent"), "Jane Doe");
    assert.equal(await evaluate("document.querySelectorAll('#viewPreview mark').length"), 2);
    assert.match(await text("#rescore"), /^78 → \d+$/);
    assert.ok(Number((await text("#rescore")).split("→")[1]) > 78);
    await shoot("04-optimized-light");
    await click('[data-view="raw"]');
    assert.ok(await visible("#viewRaw") && !(await visible("#viewPreview")));
    assert.equal(await evaluate("document.querySelector('#viewRaw').textContent"), OPTIMIZED.trim());
    await click('[data-copy="viewRaw"]');
    await until("document.querySelector('[data-copy=viewRaw]').innerText.includes('Copied')");
    assert.equal(await evaluate("navigator.clipboard.readText()"), OPTIMIZED.trim());
    await click("#dlBtn");
    for (let i = 0; i < 50 && !readdirSync(work).includes("sample_resume_ats.md"); i += 1) await sleep(100);
    assert.equal(readFileSync(join(work, "sample_resume_ats.md"), "utf8"), OPTIMIZED.trim());
    await click('[data-view="preview"]');
  });

  await step("switching to offline mode and back keeps the review", async () => {
    await click('[data-mode="offline"]');
    assert.ok(await visible("#fixList") && !(await visible("#panel-opt")) && !(await visible("#fields")));
    await click('[data-mode="ai"]');
    assert.ok(await visible("#panel-opt"));
  });

  await step("each provider keeps its own key", async () => {
    await click('[data-provider="anthropic"]');
    assert.equal(await evaluate("document.querySelector('#apiKey').value"), "");
    assert.equal(await evaluate("document.querySelector('#model').value"), "claude-opus-4-6");
    await type("#apiKey", "sk-ant-SMOKETESTKEY0123456789");
    await until("document.querySelector('#modelHint').textContent.includes('live')");
    api.heading = false;
    await click("#runBtn");
    await until("document.querySelector('#optMissing').checkVisibility()");
    api.heading = true;
    await click("#tab-crit");
    assert.match(await text("#critique"), /Next steps/);
    const anthropic = api.calls.filter(({ host }) => host === "api.anthropic.com");
    assert.equal(anthropic.at(-1).body.max_tokens, 16384);
    assert.ok(!JSON.stringify(anthropic).includes(KEY), "the OpenAI key went to Anthropic");
    await click('[data-provider="openai"]');
    assert.equal(await evaluate("document.querySelector('#apiKey').value"), KEY);
  });

  await step("a rejected key is reported without echoing it", async () => {
    api.status = 401;
    await click("#refresh");
    await until("document.querySelector('#keyHint').textContent.includes('rejected')");
    await click("#runBtn");
    await until("document.querySelector('#aiError').checkVisibility()");
    assert.ok(!(await evaluate("document.body.innerText")).includes("SMOKETEST"));
    api.status = 200;
    // The browser itself logs failed requests; those entries are expected here.
    assert.ok(problems.every((problem) => problem.includes("status of 401")), problems.join("\n"));
    problems.length = 0;
  });

  await step("the key is not stored anywhere", async () => {
    const stored = await evaluate(
      "JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie, location.href])",
    );
    assert.ok(!stored.includes("SMOKETEST"), stored);
  });

  await step("a PDF is read in the browser", async () => {
    const { targetId: printer } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId: session } = await send("Target.attachToTarget", { targetId: printer, flatten: true });
    const html = SAMPLE_RESUME.split("\n").map((line) => `<div>${line || "&nbsp;"}</div>`).join("");
    await send("Runtime.evaluate", {
      expression: `document.body.style.font = "11px Arial"; document.body.innerHTML = ${JSON.stringify(html)}`,
    }, session);
    const { data } = await send("Page.printToPDF", {}, session);
    await send("Target.closeTarget", { targetId: printer });
    writeFileSync(join(work, "printed.pdf"), Buffer.from(data, "base64"));
    await upload(join(work, "printed.pdf"));
    assert.equal(await evaluate("document.querySelector('#fileError').textContent"), "");
    assert.equal(await text("#fileName"), "printed.pdf");
    assert.equal(await score(), "78");
    assert.match(await text("#chips"), /Summary[\s\S]*Education[\s\S]*Skills[\s\S]*Projects/);
    assert.ok(!(await visible("#panel-crit")), "the old review is cleared");
  });

  await step("a DOCX is read in the browser", async () => {
    const body = paragraphs(SAMPLE_RESUME.replace("Career Journey", "Work Experience"));
    writeFileSync(join(work, "resume.docx"), zip({
      "word/document.xml":
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        `<w:body>${body}</w:body></w:document>`,
    }));
    await upload(join(work, "resume.docx"));
    assert.equal(await evaluate("document.querySelector('#fileError').textContent"), "");
    assert.equal(await score(), "85");
  });

  await step("bad files are refused and the current resume stays", async () => {
    for (const [name, content, expected] of [
      ["old.doc", "x", /Legacy \.doc files are unsupported\. Please convert to \.docx or PDF\./],
      ["big.pdf", Buffer.alloc(10 * 1024 * 1024 + 1), /exceeds the 10 MiB upload limit/],
      ["broken.pdf", "not a pdf", /Could not read this PDF/],
      ["broken.docx", "not a zip", /Could not read this DOCX/],
    ]) {
      writeFileSync(join(work, name), content);
      await upload(join(work, name));
      assert.match(await text("#fileError"), expected);
      assert.equal(await text("#fileName"), "resume.docx");
    }
  });

  await step("agent commands switch and copy", async () => {
    await click('[data-agent="codex"]');
    await click('[data-copy="skillCmd"]');
    await until("document.querySelector('[data-copy=skillCmd]').innerText.includes('Copied')");
    assert.equal(
      await evaluate("navigator.clipboard.readText()"),
      "curl -fsSL --create-dirs -o .agents/skills/ats-resume-checker/SKILL.md " +
        "https://raw.githubusercontent.com/deven367/ats-resume-checker/main/SKILL.md",
    );
    await click('[data-copy="uvxCmd"]');
    await until("document.querySelector('[data-copy=uvxCmd]').innerText.includes('Copied')");
    assert.equal(
      await evaluate("navigator.clipboard.readText()"),
      "uvx --from git+https://github.com/deven367/ats-resume-checker ats-check <resume.pdf> --json --include-text",
    );
  });

  await step("the theme follows the system and can be overridden", async () => {
    const background = () => evaluate("getComputedStyle(document.body).backgroundColor");
    const light = await background();
    await scheme("dark");
    const dark = await background();
    assert.notEqual(light, dark);
    await click("#themeToggle");
    assert.equal(await background(), light);
    await page("Page.reload");
    await until("document.readyState === 'complete' && document.querySelectorAll('.chk').length === 7");
    assert.equal(await background(), light, "the choice survives a reload");
    assert.equal(await evaluate("document.querySelector('#apiKey').value"), "", "the key does not");
    await click("#themeToggle");
    assert.equal(await background(), dark);
    await shoot("05-empty-dark");
  });

  await step("dark and phone layouts", async () => {
    await click("#sampleBtn");
    await click('[data-mode="ai"]');
    await type("#apiKey", KEY);
    await until("document.querySelector('#modelHint').textContent.includes('live')");
    await click("#runBtn");
    await until("document.querySelector('#panel-crit').checkVisibility()");
    await shoot("06-critique-dark");
    await click("#tab-opt");
    await shoot("07-optimized-dark");
    for (const width of [900, 768, 360, 320]) {
      await viewport(width, 800, width < 600);
      await shoot(`08-width-${width}`);
    }
    await viewport(390, 844, true);
    await scheme("light");
    await click("#agentToggle");
    assert.ok(await visible("#skillCmd"));
    await shoot("09-phone-light");
  });

  const hosts = [...new Set(requests.filter((request) => /^https?:/.test(request)).map((request) => new URL(request).host))];
  assert.deepEqual(
    hosts.sort(),
    [new URL(url).host, "api.anthropic.com", "api.openai.com", "cdn.jsdelivr.net"].sort(),
  );
  console.log("ok - the page contacted only itself, the two providers and jsDelivr");
}

try {
  await scenario();
} finally {
  chrome.removeAllListeners("exit");
  const exited = new Promise((resolve) => chrome.once("exit", resolve));
  chrome.kill();
  await Promise.race([exited, sleep(5000)]);
  server.closeAllConnections();
  server.close();
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log("All browser checks passed.");
process.exit(0);
