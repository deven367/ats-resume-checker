# ATS Resume Checker

## Project overview

CLI, AI agent skill (`SKILL.md`), and zero-build GitHub Pages web app (`site/`) that score PDF/DOCX resumes for ATS compatibility with deterministic offline rules and optional OpenAI/Anthropic LLM reviews.

## Tech stack

- **Python 3.10+** (`uv` + `pyproject.toml`, PEP 735 `[dependency-groups]` for `test` and `anthropic`)
- `pdfplumber` (PDF), `python-docx` (DOCX), `typer` + `rich` (CLI), `openai` SDK (included), `anthropic` SDK (optional)
- **Static web app (`site/`):** vanilla HTML/CSS/ES modules, pinned hash-checked `pdfjs-dist` & `jszip`, tested with Node 22+ (`node --test`) and headless Chromium

## Project structure

```
ats_checker/
  __init__.py
  __main__.py      # python -m ats_checker entrypoint
  cli.py           # Typer CLI, Rich & --json rendering
  parser.py        # PDF/DOCX text extraction & section splitting
  checker.py       # 7 ATS scoring checks (100 pts) & JSON serializer
  llm.py           # OpenAI / Anthropic SDK integration
SKILL.md           # 1-line AI agent skill (Claude Code / Codex)
site/              # static GitHub Pages app (zero build step)
  checker.js       # port of parser.py headings + checker.py rules (pure)
  parser.js        # PDF/DOCX extraction (pure helpers + browser glue)
  llm.js           # browser BYOK calls, prompts, model filter, reply splitting
  markdown.js      # safe Markdown -> node tree -> DOM (no innerHTML)
tests/             # pytest suite + tests/site/ Node tests & Chromium smoke script
```

## How to run

```bash
uv sync --locked --group test --group anthropic
uv run ats-check path/to/resume.pdf                # offline rule-based check
uv run ats-check resume.pdf --json --include-text  # structured output for agents (see SKILL.md)
uv run ats-check resume.docx --llm auto            # + LLM review (openai / anthropic / auto)
uv run pytest tests/ -v                            # full suite + Python<->JS parity (80% branch gate)
npm test                                           # site JS unit tests (Node 22+)
npm run test:browser                               # headless Chromium smoke test
```

## Workflow conventions

- New features and refactors always go through PRs (never commit directly to `main`).
- Run and verify tests before pushing; use `--no-cov` only for focused single-file pytest runs.
- Keep `CLAUDE.md` concise (<=5,000 chars) and update durable invariants when behavior changes.

## Invariants & session learnings

- Summary, Projects, and Certifications are optional sections — never penalize if missing.
- `--llm` replaces regex checks (`get_full_analysis()`); `_build_supplement_prompt()` must keep returning `(system, user)` with section-aware formatting.
- Prompts resolve today's date at call time, preserve full sections within the 50k cap, reject truncated/empty replies, combine all Anthropic text blocks, and omit OpenAI `temperature` (use `max_completion_tokens`).
- `--llm auto` prioritizes providers with configured env keys and reports all attempted provider errors.
- DOCX extraction traverses body tables in order, includes unlinked headers/footers once, preserves direct/inherited list numbering, and skips duplicate merged cells. Legacy binary `.doc` files are rejected everywhere with conversion guidance.
- Scoring shares parser heading aliases, matches distinct whole-word verbs, exempts recognized bullet glyphs/curly quotes, tightens phone matching against years/IDs, and awards numeric credit only in English achievement contexts.
- `--json` stdout carries only the JSON payload (no Rich/ANSI); errors exit 1 with `{"error": ...}` on the last line of stderr. Route CLI errors through `_fail()` and escape Rich markup in human output.
- PyPI's `ats-resume-checker` belongs to an unrelated author — docs and `SKILL.md` must always use `uvx --from git+https://github.com/deven367/ats-resume-checker ats-check`.
- `site/checker.js` mirrors `parser.py` headings and `checker.py` rules: update both together and verify with `tests/test_site_parity.py`. JS `\s`/`\w`/`\b`/`trim()` differ from Python outside ASCII, so use the module's helpers.
- Site security: never use `innerHTML` (render via `markdown.js` `toDom`), keep API keys strictly in memory per provider, never display raw 401 bodies, update CSP `connect-src` for new hosts, and update SHA-384 SRI hashes in `parser.js` when bumping reader libs.
- Site prompts request a `## Optimized Resume` delimiter with fallback to the full reply; run `npm run test:browser` after UI changes.
