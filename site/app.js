/** Page logic. State lives in this module, in memory: a reload forgets the resume and the keys. */

import { REQUIRED_SECTIONS, analyseResume } from "./checker.js";
import { PROVIDERS, listModels, reviewResume } from "./llm.js";
import { parseMarkdown, toDom } from "./markdown.js";
import { extractText, fileExtension } from "./parser.js";
import { countPlaceholders, markdownToPlainText, resumePreview } from "./resume-view.js";
import { SAMPLE_NAME, SAMPLE_RESUME } from "./sample.js";

const $ = (id) => document.getElementById(id);

const state = {
  mode: "offline",
  provider: "openai",
  tab: "crit",
  view: "preview",
  resume: null, // { name, text, report, ms }
  review: null, // { provider, model, seconds, critique, optimized, score, usage }
  error: "",
  running: null, // { controller, model, started }
  // Each provider keeps its own key, so one provider's key is never sent to the other.
  access: Object.fromEntries(
    Object.entries(PROVIDERS).map(([id, { defaultModels }]) => [
      id,
      { key: "", models: defaultModels, model: defaultModels[0], status: "idle", message: "" },
    ]),
  ),
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Create an element. Strings become text nodes, never HTML. */
function h(tag, props = {}, ...children) {
  const element = Object.assign(document.createElement(tag), props);
  element.append(...children);
  return element;
}

function icon(name, className = "", label = "") {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  svg.setAttribute("class", `ic ${className}`.trim());
  if (label) {
    svg.setAttribute("role", "img");
    svg.setAttribute("aria-label", label);
  } else {
    svg.setAttribute("aria-hidden", "true");
  }
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

const plural = (count, noun) => `${count.toLocaleString("en-US")} ${noun}${count === 1 ? "" : "s"}`;

const announce = (message) => {
  $("status").textContent = message;
};

/** Wire a segmented control whose buttons carry `data-<key>`. */
function onSegment(id, key, handler) {
  $(id).addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (button) handler(button.dataset[key]);
  });
}

function pressSegment(id, key, value) {
  for (const button of $(id).children) {
    button.setAttribute("aria-pressed", String(button.dataset[key] === value));
  }
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = h("textarea", { value: text, className: "sr" });
    document.body.append(area);
    area.select();
    const copied = document.execCommand("copy");
    area.remove();
    return copied;
  }
}

// ---------------------------------------------------------------------------
// Resume and offline score
// ---------------------------------------------------------------------------

let loadNumber = 0;

function setResume(name, text) {
  const started = performance.now();
  const report = analyseResume(text);
  state.resume = { name, text, report, ms: performance.now() - started };
  announce(`Offline score ${report.overall_score} out of 100.`);
}

function clearReview() {
  state.running?.controller.abort();
  state.running = null;
  state.review = null;
  state.error = "";
}

async function loadFile(file) {
  if (!file) return;
  loadNumber += 1;
  const current = loadNumber;
  showFileError("");
  $("drop").setAttribute("aria-busy", "true");
  for (const button of document.querySelectorAll("[data-pick]")) button.disabled = true;
  try {
    const text = await extractText(file);
    if (current !== loadNumber) return;
    clearReview();
    setResume(file.name, text);
  } catch (error) {
    if (current === loadNumber) showFileError(error.message);
  } finally {
    if (current === loadNumber) {
      $("drop").removeAttribute("aria-busy");
      for (const button of document.querySelectorAll("[data-pick]")) button.disabled = false;
      renderResume();
      renderResults();
    }
  }
}

function loadSample() {
  loadNumber += 1; // a file that is still loading must not replace the sample
  showFileError("");
  clearReview();
  setResume(SAMPLE_NAME, SAMPLE_RESUME);
  renderResume();
  renderResults();
}

function showFileError(message) {
  $("fileError").textContent = message;
  $("fileError").hidden = !message;
}

function checkRow(check, scored) {
  const passed = check.score === check.max_score;
  const bar = h("i");
  bar.style.width = `${scored ? (check.score / check.max_score) * 100 : 0}%`;
  return [
    ...(scored
      ? [
          icon("chev", "chev"),
          icon(passed ? "check" : "alert", "st", passed ? "Passed" : "Needs attention"),
        ]
      : []),
    h("span", { className: "chk-name" }, check.name),
    h("span", { className: "chk-score" }, scored ? String(check.score) : "–",
      h("small", {}, `/${check.max_score}`)),
    h("span", { className: "chk-bar" }, bar),
  ];
}

function checkDetails(check, open) {
  const line = (tag, text) =>
    h("li", { className: tag === "ok" ? "is-ok" : "" },
      h("span", { className: `tag ${tag}` }, tag), h("span", {}, text));
  const failed = check.score < check.max_score;
  return h("details", { className: failed ? "chk warn" : "chk", open },
    h("summary", { className: "chk-row" }, ...checkRow(check, true)),
    h("ul", {},
      ...check.passed.map((text) => line("ok", text)),
      ...check.warnings.map((text) => line("warn", text)),
      ...check.suggestions.map((text) => line("fix", text))));
}

const pointsLost = (check) => check.max_score - check.score;

function renderResume() {
  const { resume } = state;
  $("fileEmpty").hidden = Boolean(resume);
  $("fileLoaded").hidden = !resume;

  if (!resume) {
    $("checks").replaceChildren(...analyseResume("").checks.map((check) =>
      h("div", { className: "chk idle" },
        h("div", { className: "chk-row" }, ...checkRow(check, false)))));
    $("gauge").dataset.level = "none";
    return;
  }

  const { report, ms, name } = resume;
  const { checks, overall_score: score } = report;
  const sections = report.sections_detected.filter((title) => title !== "Resume");
  $("fileExt").textContent = fileExtension(name).slice(1).toUpperCase();
  $("fileName").textContent = name;
  $("fileName").title = name;
  $("fileSub").textContent =
    `${plural(report.word_count, "word")} · ${plural(sections.length, "section")} detected`;
  $("chips").replaceChildren(
    ...sections.map((title) =>
      h("li", { className: "chip" }, title === "Professional Summary" ? "Summary" : title)),
    ...REQUIRED_SECTIONS.filter((title) => !sections.includes(title)).map((title) =>
      h("li", { className: "chip miss" }, icon("alert"), `${title} not found`)),
  );

  const failing = checks.filter((check) => pointsLost(check) > 0);
  const recoverable = report.max_score - score;
  $("gauge").dataset.level = score >= 75 ? "high" : score >= 50 ? "mid" : score > 0 ? "low" : "none";
  $("gauge").setAttribute("aria-label", `Offline ATS score ${score} out of 100`);
  $("gaugeArc").setAttribute("stroke-dasharray", `${score} 100`);
  $("gaugeNum").textContent = score;
  $("scoreStat").textContent = failing.length
    ? `${checks.length - failing.length} pass · ${failing.length} to fix`
    : "All 7 checks pass";
  const time = ms < 1 ? "under 1 ms" : `${ms.toFixed(ms < 10 ? 1 : 0)} ms`;
  $("scoreSub").textContent =
    `${recoverable ? `${recoverable} pts recoverable` : "Full marks"}\n${time} · 0 network calls`;

  const worst = [...failing].sort((a, b) => pointsLost(b) - pointsLost(a));
  $("checks").replaceChildren(...checks.map((check) => checkDetails(check, check === worst[0])));

  $("fixTotal").textContent = `+${recoverable} pts`;
  $("fixList").replaceChildren(...worst.map((check) =>
    h("li", {},
      h("b", {}, check.name),
      h("span", { className: "pts" }, `+${pointsLost(check)}`),
      h("p", {}, check.suggestions.join(" ")))));
}

// ---------------------------------------------------------------------------
// Provider, key and models
// ---------------------------------------------------------------------------

let discovery = null; // AbortController of the model request in flight
let discoveryTimer = 0;

function renderAccess() {
  const { provider, running } = state;
  const { name, keyHint } = PROVIDERS[provider];
  const access = state.access[provider];
  pressSegment("provSeg", "provider", provider);

  if ($("apiKey").value !== access.key) $("apiKey").value = access.key;
  $("apiKey").placeholder = keyHint;
  const [dot, text] = $("keyHint").children;
  dot.className = `dot ${{ live: "", error: "warn" }[access.status] ?? "idle"}`.trim();
  text.textContent =
    access.status === "live"
      ? "Key accepted · held in memory only"
      : access.status === "error"
        ? access.message
        : `Your ${name} key · held in memory only`;

  $("model").replaceChildren(...access.models.map((model) =>
    h("option", { value: model, selected: model === access.model }, model)));
  $("model").title = access.model;
  $("modelHint").textContent = {
    loading: "Fetching /v1/models…",
    live: `${plural(access.models.length, "model")} · live from /v1/models`,
  }[access.status] ?? `${plural(access.models.length, "default model")}`;
  $("refresh").firstElementChild.classList.toggle("spinning", access.status === "loading");

  for (const control of $("fields").querySelectorAll("button, input, select")) {
    control.disabled = Boolean(running) && control.id !== "runBtn";
  }
  $("runBtn").textContent = running ? "Cancel" : "Run review";
  $("runBtn").classList.toggle("primary", !running);
}

function cancelDiscovery() {
  clearTimeout(discoveryTimer);
  discovery?.abort();
  discovery = null;
  for (const access of Object.values(state.access)) {
    if (access.status === "loading") access.status = "idle";
  }
}

async function discoverModels() {
  cancelDiscovery();
  const { provider } = state;
  const access = state.access[provider];
  const controller = new AbortController();
  discovery = controller;
  access.status = "loading";
  renderAccess();
  try {
    const models = await listModels(provider, { apiKey: access.key, signal: controller.signal });
    if (discovery !== controller) return;
    access.models = models;
    if (!models.includes(access.model)) access.model = models[0];
    access.status = "live";
  } catch (error) {
    if (discovery !== controller) return;
    access.status = "error";
    access.message = error.message;
  }
  discovery = null;
  renderAccess();
}

function setKey(value) {
  cancelDiscovery();
  state.error = "";
  const access = state.access[state.provider];
  access.key = value;
  access.status = "idle";
  access.models = PROVIDERS[state.provider].defaultModels;
  if (!access.models.includes(access.model)) access.model = access.models[0];
  renderAccess();
  renderResults();
  // Look the models up once a pasted or typed key settles.
  if (value.trim().length >= 20) discoveryTimer = setTimeout(discoverModels, 500);
}

function setProvider(provider) {
  if (provider === state.provider) return;
  cancelDiscovery();
  state.provider = provider;
  state.error = "";
  hideKey();
  renderAccess();
  renderResults();
}

function hideKey() {
  $("apiKey").type = "password";
  $("keyToggle").setAttribute("aria-pressed", "false");
  $("keyToggle").setAttribute("aria-label", "Show API key");
}

// ---------------------------------------------------------------------------
// AI review
// ---------------------------------------------------------------------------

function setMode(mode) {
  state.mode = mode;
  pressSegment("modeSeg", "mode", mode);
  $("fields").hidden = mode !== "ai";
  renderResults();
}

async function run() {
  if (state.running) {
    state.running.controller.abort();
    return;
  }
  const { provider, resume } = state;
  const { key, model } = state.access[provider];
  if (!resume || !key.trim()) {
    state.error = resume
      ? `Enter your ${PROVIDERS[provider].name} API key first.`
      : "Add a resume first, or try the sample.";
    state.review = null;
    renderResults();
    (resume ? $("apiKey") : document.querySelector("[data-pick]")).focus();
    return;
  }

  const running = { controller: new AbortController(), model, started: performance.now() };
  state.running = running;
  state.review = null;
  state.error = "";
  hideKey();
  renderAccess();
  renderResults();
  announce(`Reviewing with ${model}.`);
  // On a phone the results sit below the scorecard, so bring them into view.
  if ($("right").getBoundingClientRect().top > innerHeight * 0.8) {
    $("right").scrollIntoView({ block: "start" });
  }
  const timer = setInterval(renderMeta, 1000);
  try {
    const review = await reviewResume(provider, {
      apiKey: key, model, resumeText: resume.text, signal: running.controller.signal,
    });
    if (state.running !== running) return; // the resume was replaced meanwhile
    const seconds = (performance.now() - running.started) / 1000;
    state.review = { provider, seconds, ...review };
    announce("The AI review is ready.");
  } catch (error) {
    if (state.running !== running) return;
    if (error.name !== "AbortError") state.error = error.message;
  } finally {
    clearInterval(timer);
    if (state.running === running) state.running = null;
    renderAccess();
    renderReview();
    renderResults();
  }
}

/** Fill the critique and resume panels from a finished review. */
function renderReview() {
  const { review, resume } = state;
  if (!review) return;
  const { critique, optimized, score, usage, provider } = review;

  $("duo").hidden = score === null;
  $("duoRule").textContent = resume.report.overall_score;
  $("duoAi").textContent = score ?? "";
  // The score line is already shown above, so drop it from the text.
  const body = critique.replace(/^[^\w\n]*ATS score:?[^\w\n]*\d{1,3}\s*\/\s*100[^\w\n]*(?:\n|$)/im, "");
  $("critique").replaceChildren(
    toDom(parseMarkdown(body.trim() || "The model returned only the optimized resume."), document));

  $("sentHost").textContent = PROVIDERS[provider].host;
  $("sentTokens").textContent =
    usage.input && usage.output
      ? ` · ${usage.input.toLocaleString("en-US")} tokens in, ${usage.output.toLocaleString("en-US")} out`
      : "";

  $("optMissing").hidden = Boolean(optimized);
  $("optReady").hidden = !optimized;
  if (!optimized) return;
  $("viewPreview").replaceChildren(toDom(resumePreview(optimized), document));
  $("viewRaw").textContent = optimized;

  const before = resume.report.overall_score;
  const after = analyseResume(markdownToPlainText(optimized)).overall_score;
  const placeholders = countPlaceholders(optimized);
  $("rescore").textContent = `${before} → ${after}`;
  $("rescoreDelta").textContent = after === before ? "no change" : `${after > before ? "+" : "−"}${Math.abs(after - before)}`;
  $("rescoreDelta").classList.toggle("none", after <= before);
  $("rescoreNote").textContent = placeholders
    ? `Fill in ${plural(placeholders, "highlighted placeholder")} before you use it.`
    : "Check every fact before you use it.";
}

function renderMeta() {
  const { running, review, mode } = state;
  const seconds = running && Math.floor((performance.now() - running.started) / 1000);
  $("meta").textContent =
    mode !== "ai" ? ""
    : running ? `calling ${running.model}… ${seconds} s`
    : review ? `${review.model} · ${review.seconds.toFixed(1)} s`
    : "";
}

/** Show the right-hand panel that matches the mode, tab and review state. */
function renderResults() {
  const { mode, tab, view, review, running, error, resume, provider } = state;
  const ai = mode === "ai";
  const showReview = ai && review && !running;

  $("offlinePanel").hidden = ai;
  const hasFixes = Boolean(resume) && resume.report.overall_score < resume.report.max_score;
  $("fixes").hidden = !hasFixes;
  $("offlineText").textContent = hasFixes
    ? "Want these rewritten for you? Use your own OpenAI or Anthropic key."
    : resume
      ? "Full marks on all 7 checks. An AI review can still critique the wording, using your own OpenAI or Anthropic key."
      : "Add a resume to see what to fix first. The offline score needs no key and sends nothing anywhere.";

  $("aiEmpty").hidden = !ai || showReview;
  $("aiError").hidden = !error;
  $("aiError").textContent = error;
  $("aiBusy").hidden = !running;
  $("aiHelp").hidden = Boolean(running);
  $("aiHelp").firstElementChild.textContent = resume
    ? `Paste your ${PROVIDERS[provider].name} key and run the review. You get a written critique and a rewritten resume you can copy or download.`
    : "Add a resume, or try the sample, to run an AI review.";

  $("panel-crit").hidden = !showReview || tab !== "crit";
  $("panel-opt").hidden = !showReview || tab !== "opt";
  for (const id of ["crit", "opt"]) {
    const button = $(`tab-${id}`);
    button.setAttribute("aria-selected", String(ai && tab === id));
    button.tabIndex = tab === id ? 0 : -1;
    button.disabled = !ai;
  }

  pressSegment("viewSeg", "view", view);
  $("viewPreview").hidden = view !== "preview";
  $("viewRaw").hidden = view !== "raw";
  $("sent").hidden = !showReview;
  renderMeta();
}

function setTab(tab) {
  state.tab = tab;
  renderResults();
}

function downloadMarkdown() {
  const base = state.resume.name.replace(/\.[^.]+$/, "");
  const url = URL.createObjectURL(new Blob([state.review.optimized], { type: "text/markdown" }));
  const anchor = h("a", { href: url, download: `${base}_ats.md` });
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

for (const button of document.querySelectorAll("[data-pick]")) {
  button.addEventListener("click", () => $("fileInput").click());
}
$("fileInput").addEventListener("change", (event) => {
  loadFile(event.target.files[0]);
  event.target.value = ""; // so picking the same file again still fires
});
$("sampleBtn").addEventListener("click", loadSample);

// Accept drops anywhere. A drop that misses would otherwise navigate away from the page.
let dragDepth = 0;
const hasFiles = (event) => event.dataTransfer?.types.includes("Files");
const setDrag = (depth) => {
  dragDepth = Math.max(0, depth);
  $("drop").classList.toggle("drag", dragDepth > 0);
};
addEventListener("dragenter", (event) => hasFiles(event) && setDrag(dragDepth + 1));
addEventListener("dragleave", (event) => hasFiles(event) && setDrag(dragDepth - 1));
addEventListener("dragover", (event) => hasFiles(event) && event.preventDefault());
addEventListener("drop", (event) => {
  if (!hasFiles(event)) return;
  event.preventDefault();
  setDrag(0);
  loadFile(event.dataTransfer.files[0]);
});

onSegment("modeSeg", "mode", setMode);
$("enableAI").addEventListener("click", () => {
  setMode("ai");
  $("apiKey").focus();
});

onSegment("provSeg", "provider", setProvider);
$("apiKey").addEventListener("input", (event) => setKey(event.target.value));
$("apiKey").addEventListener("keydown", (event) => event.key === "Enter" && run());
$("keyToggle").addEventListener("click", () => {
  if ($("apiKey").type === "text") {
    hideKey();
    return;
  }
  $("apiKey").type = "text";
  $("keyToggle").setAttribute("aria-pressed", "true");
  $("keyToggle").setAttribute("aria-label", "Hide API key");
});
$("model").addEventListener("change", (event) => {
  state.access[state.provider].model = event.target.value;
  event.target.title = event.target.value;
});
$("refresh").addEventListener("click", discoverModels);
$("runBtn").addEventListener("click", run);

for (const id of ["crit", "opt"]) {
  const other = id === "crit" ? "opt" : "crit";
  $(`tab-${id}`).addEventListener("click", () => setTab(id));
  $(`tab-${id}`).addEventListener("keydown", (event) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    setTab(other);
    $(`tab-${other}`).focus();
  });
}
onSegment("viewSeg", "view", (view) => {
  state.view = view;
  renderResults();
});
$("dlBtn").addEventListener("click", downloadMarkdown);

for (const button of document.querySelectorAll("[data-copy]")) {
  const label = button.querySelector("span");
  const initial = label.textContent;
  let timer = 0;
  button.addEventListener("click", async () => {
    const copied = await copyText($(button.dataset.copy).textContent);
    label.textContent = copied ? "Copied" : "Copy failed";
    announce(label.textContent);
    clearTimeout(timer);
    timer = setTimeout(() => {
      label.textContent = initial;
    }, 1600);
  });
}

onSegment("agentSeg", "agent", (agent) => {
  pressSegment("agentSeg", "agent", agent);
  const folder = agent === "codex" ? ".agents" : ".claude";
  $("skillCmd").textContent = $("skillCmd").textContent.replace(/-o \.\w+/, `-o ${folder}`);
});
$("agentToggle").addEventListener("click", () => {
  const expanded = $("agentToggle").getAttribute("aria-expanded") === "true";
  $("agentToggle").setAttribute("aria-expanded", String(!expanded));
});

renderResume();
renderAccess();
renderResults();
