# ATS Resume Checker

## Project overview

Simple CLI tool that scores resumes for ATS (Applicant Tracking System) compatibility
and gives actionable feedback. Rule-based scoring with optional LLM-powered next-step suggestions.

## Tech stack

- **Python 3.10+** (venv at `.venv/`)
- `pdfplumber` — PDF text extraction
- `python-docx` — DOCX text extraction
- `typer` + `rich` — CLI framework and terminal output
- `openai` SDK — LLM analysis via gpt-5.4 (included)
- `anthropic` SDK — optional provider (`uv sync --group anthropic`)
- Installable via `uv sync` or `pip install -e .` (uses `pyproject.toml`)

## Project structure

```
ats_checker/
  __init__.py
  __main__.py      # python -m ats_checker entrypoint
  cli.py           # Typer CLI, rendering logic
  parser.py        # PDF/DOCX text extraction
  checker.py       # ATS scoring rules and report generation
  llm.py           # LLM suggestions (openai / anthropic SDKs)
fasthtml_app.py    # local/server web UI
site/              # static GitHub Pages app: vanilla HTML/CSS/ES modules, no build step
  checker.js       # port of parser.py headings + checker.py rules (pure)
  parser.js        # PDF/DOCX extraction (pure helpers + browser glue)
  llm.js           # browser BYOK calls, prompts, model filter, reply splitting (pure)
  markdown.js      # safe Markdown -> node tree -> DOM (pure)
tests/site/        # node --test files, parity runner, headless Chromium smoke script
```

## How to run

```bash
source .venv/bin/activate
ats-check path/to/resume.pdf                # rule-based check only
ats-check resume.docx --llm auto            # + LLM suggestions (auto-detect provider)
ats-check resume.docx --llm openai          # force OpenAI (gpt-5.4)
ats-check resume.docx --llm anthropic       # force Anthropic (claude-opus-4-6)
ats-check resume.pdf --json --include-text  # structured output for agents (see SKILL.md)
python -m ats_checker resume.docx            # module invocation
```

## ATS checks (7 checks, 100 points total)

| Check                | Max | What it looks for                           |
|----------------------|-----|---------------------------------------------|
| Contact Information  | 15  | Email, phone, LinkedIn URL                  |
| Standard Sections    | 20  | Experience, Education, Skills, Summary, etc |
| Action Verbs         | 15  | Strong verbs in bullet points               |
| Quantifiable Results | 15  | Numbers, percentages, dollar amounts        |
| Resume Length        | 10  | Word count sweet spot (300-800 words)       |
| Formatting & ATS Tips| 15  | Bullet points, URLs, special characters     |
| Skills / Keywords    | 10  | Dedicated skills section, parseable keywords|

## Key design decisions

- Rule-based scoring is fast, offline, deterministic — runs without any API key
- LLM step is opt-in (`--llm` flag); defaults are gpt-5.4 and claude-opus-4-6
- LLM module uses official SDKs (`openai`, `anthropic`) — no raw HTTP calls
- Single `analyse_resume(text) -> ATSReport` function as the core API
- All checks return `CheckResult` with `passed`, `warnings`, and `suggestions`
- `typer` chosen for minimal CLI boilerplate; `rich` for colored terminal output

## Workflow conventions

- Update CLAUDE.md after every session with what was learnt
- New features and refactors always go through PRs (never commit directly to main)
- After every iteration, run and verify tests before pushing

## Development notes

- Workspace uses a venv created with uv Python 3.13 (`.venv/`)
- You are free to install dependencies in this `.venv`
- Once the `.venv` is activated, there is no need to activate it again.
- `pyproject.toml` declares the `ats-check` console script
- Uses `[dependency-groups]` (PEP 735) for test/anthropic deps — requires `uv`
- Run tests: `.venv/bin/python -m pytest tests/ -v` (or `uv run pytest tests/ -v`)
- CI runs on Python 3.10-3.12 via GitHub Actions with `uv`

## Session learnings

- `source .venv/bin/activate` may not work in sandboxed shells; use `.venv/bin/python` directly
- Summary, Projects, Certifications are optional resume sections — don't penalize if missing
- When `--llm` is used, regex checks are redundant — let the LLM do the full analysis
- `llm.py` has two modes: `get_llm_suggestions()` (supplement existing report) and `get_full_analysis()` (LLM-only, no regex)
- Always validate CLI flag inputs; `--llm` only accepts `openai`, `anthropic`, `auto`
- Preserve the LLM prompt helper contract: `_build_supplement_prompt()` returns `(system, user)`, and both LLM prompt paths should reuse the section-aware resume formatter so later sections survive truncation
- Validate web provider/model pairs before extraction. Pass pasted keys directly to request-local SDK clients; never put them in process environment variables.
- OpenAI model choices in the frontend should track current GPT-5.4 family docs, and Anthropic choices should track current Claude 4.6/4.5 docs rather than older GPT-4o or Claude 3.5/3.7-era defaults
- Current OpenAI Chat Completions calls for GPT-5.4-class models should use `max_completion_tokens`; `max_tokens` triggers a 400 unsupported-parameter error
- The current web frontend is FastHTML-based (`python-fasthtml`), using a GET home page, a small HTMX model-options route, and a multipart POST analyze route for file uploads
- Use `FastHTML` directly without implicit static routes; `fast_app()` exposes the working directory and its helper does not confine traversal. Render feedback with `MarkdownIt("commonmark", {"html": False})` server-side, not unsanitized `MarkdownJS()`.
- CI and local full-suite setup use `uv sync --locked --group test --group anthropic --group web`. Pytest collects branch coverage with `--cov=ats_checker` and enforces 80%; focused regressions use `--no-cov`.
- DOCX extraction traverses body tables in order, includes unlinked headers/footers once, and preserves direct or inherited list numbering; merged table cells are not duplicated.
- Preserve full sectioned prompts when they fit the formatted-input cap; budget sections only for oversized resumes. Reject token-limit responses and combine all Anthropic text blocks.
- Web parsing and SDK calls run in the framework thread pool. Concurrent requests and failure paths must leave environment credentials unchanged; CLI callers still use SDK environment defaults.
- Scoring shares parser heading aliases, matches distinct whole-word verbs, and awards numeric credit only for English achievement contexts, not dates/contact metadata or link contents.
- Legacy binary `.doc` files are rejected everywhere with conversion guidance; corrupt uploads never leak server temp paths, and `/analyze` enforces a 10 MiB cap while HTMX 400s return fragments.
- Prompts resolve the current date at call time, OpenAI requests omit custom `temperature`, `--llm auto` prioritizes configured keys and reports all provider errors, and CLI output escapes Rich markup.
- `--json` stdout carries only the payload (no Rich output); errors are one-line `{"error": ...}` JSON, the last line of stderr, with exit 1. Route new CLI errors through `_fail()` and update `SKILL.md` and README when the payload changes.
- The PyPI package `ats-resume-checker` belongs to an unrelated author. Docs must use `uvx --from git+https://github.com/deven367/ats-resume-checker ats-check`, never `uvx ats-resume-checker`.
- `site/checker.js` is a port of `parser.py` headings and `checker.py`: change rules, aliases or messages in both. `tests/test_site_parity.py` compares full reports, including fuzzed Unicode, and also runs `node --test`; it skips without Node locally but fails in CI. JS `\s`, `\w`, `\b`, `trim()` differ from Python outside ASCII, so use the module's helpers.
- Site security: never use `innerHTML`; render through `markdown.js` `toDom`. Keys live in memory per provider, and 401 bodies are never shown because OpenAI echoes the key. New network hosts need a CSP `connect-src` entry, and a library bump needs a new SHA-384 hash in `parser.js`.
- Site prompts ask for a `## Optimized Resume` delimiter; `splitResponse()` falls back to showing the full reply. After UI changes run `npm run test:browser`, which fakes both provider APIs.
