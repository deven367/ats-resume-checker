# ATS Resume Checker

[![Tests](https://github.com/deven367/ats-resume-checker/actions/workflows/tests.yml/badge.svg)](https://github.com/deven367/ats-resume-checker/actions/workflows/tests.yml)
[![Python 3.10+](https://img.shields.io/badge/python-3.10%2B-blue)](pyproject.toml)
[![Web App](https://img.shields.io/badge/web%20app-deven367.github.io-0f766e)](https://deven367.github.io/ats-resume-checker/)

Score PDF and DOCX resumes for ATS (Applicant Tracking System) compatibility with deterministic offline rules, structured JSON for AI agents, or an optional LLM review and rewrite.

> **Try it in your browser:** [deven367.github.io/ats-resume-checker](https://deven367.github.io/ats-resume-checker/) — 100% client-side, no install, and your resume never leaves your device unless you run an optional AI review with your own OpenAI or Anthropic key.

## Use it with an AI agent

Install the [skill](SKILL.md) with one line from your workspace root:

**Claude Code**

```bash
curl -fsSL --create-dirs -o .claude/skills/ats-resume-checker/SKILL.md https://raw.githubusercontent.com/deven367/ats-resume-checker/main/SKILL.md
```

**Codex**

```bash
curl -fsSL --create-dirs -o .agents/skills/ats-resume-checker/SKILL.md https://raw.githubusercontent.com/deven367/ats-resume-checker/main/SKILL.md
```

Then ask the agent to check your resume. It runs the local scorer via `uvx` (no clone or separate API key needed), explains the highest-impact fixes, and can edit your resume source and re-score it in a loop.

**Without installing the skill**, paste this prompt into Claude Code, Codex, or another coding agent:

```text
Score my resume at <path/to/resume.pdf> for ATS compatibility: follow the SKILL.md in https://github.com/deven367/ats-resume-checker and show me the most important fixes first.
```

## CLI quick start

Requires Python 3.10+. Run directly without cloning using [`uv`](https://docs.astral.sh/uv/):

```bash
# Offline rule-based score (PDF or DOCX; no API key needed)
uvx --from git+https://github.com/deven367/ats-resume-checker ats-check path/to/resume.pdf

# Structured JSON for scripts and AI agents
uvx --from git+https://github.com/deven367/ats-resume-checker ats-check path/to/resume.pdf --json --include-text

# Full LLM review + ATS-optimized rewrite (uses OPENAI_API_KEY or ANTHROPIC_API_KEY)
uvx --from git+https://github.com/deven367/ats-resume-checker ats-check path/to/resume.pdf --llm auto
```

> This package is not published on PyPI—the `ats-resume-checker` package there is unrelated. Always keep `--from git+https://github.com/deven367/ats-resume-checker`.

From a local clone:

```bash
uv sync                          # base CLI + OpenAI (add --group anthropic / --group web as needed)
uv run ats-check resume.docx     # or: uv run python -m ats_checker resume.docx
uv run ats-check resume.pdf --llm openai     # default: gpt-5.4
uv run ats-check resume.pdf --llm anthropic  # default: claude-opus-4-6
```

## What it checks

| Check                 | Weight | What it looks for                                      |
|-----------------------|--------|--------------------------------------------------------|
| Contact Information   | 15     | Email, formatted phone number, LinkedIn URL            |
| Standard Sections     | 20     | Standalone Experience, Education, and Skills headings  |
| Action Verbs          | 15     | Distinct, whole-word action verbs                      |
| Quantifiable Results  | 15     | Achievement percentages, money, counts, and timings    |
| Resume Length         | 10     | Word count (sweet spot: 300–800 words for 1 page)      |
| Formatting & ATS Tips | 15     | Bullet points, URL count, unusual special characters   |
| Skills / Keywords     | 10     | Dedicated skills section with parseable keywords       |

Summary, Projects, and Certifications are optional and never penalized when absent. DOCX extraction includes tables, section headers/footers, and native list markers; legacy binary `.doc` files are rejected with conversion guidance. Contact numbers, dates, and URLs are excluded from achievement metrics (metric contexts are English).

### JSON output

`--json` prints a single JSON object to stdout with no ANSI formatting:

```json
{
  "file": "resume.pdf",
  "overall_score": 78,
  "max_score": 100,
  "word_count": 542,
  "sections_detected": ["Header", "Experience", "Education", "Skills"],
  "checks": [
    {
      "name": "Contact Information",
      "score": 10,
      "max_score": 15,
      "passed": ["Email address found.", "Phone number found."],
      "warnings": ["No LinkedIn profile link detected."],
      "suggestions": ["Add your LinkedIn profile URL (linkedin.com/in/yourname)."]
    }
  ]
}
```

- `--include-text` (requires `--json`) adds `text` and `sections` (`title`, `content`).
- `--json --llm <provider>` outputs `{file, provider, model, suggestions}` instead of rule scores.
- Failures exit `1` with empty stdout and `{"error": "..."}` on the last line of stderr (CLI usage errors exit `2`).

## Web apps

### Static site (GitHub Pages)

[`site/`](site) is a zero-build, 100% client-side web app deployed to [deven367.github.io/ats-resume-checker](https://deven367.github.io/ats-resume-checker/) via [`.github/workflows/pages.yml`](.github/workflows/pages.yml):

- **Instant offline score:** extracts PDF/DOCX text in the browser and runs the same seven checks as the CLI (verified field-by-field by Python↔JS parity tests).
- **Optional AI review (BYOK):** calls OpenAI or Anthropic directly from your browser with your own key (held in memory only), renders a critique and an ATS-optimized resume preview with Copy/Download, and re-scores the rewrite offline.
- **Privacy & security:** strict Content-Security-Policy limits network hosts to `api.openai.com`, `api.anthropic.com`, and `cdn.jsdelivr.net` (which serves pinned, hash-checked PDF/DOCX readers).

Preview locally (ES modules require HTTP rather than `file://`):

```bash
python -m http.server -d site 8000
```

*Note:* The browser DOCX parser reads text inside Word content controls and tracked insertions, which `python-docx` skips, so template-heavy DOCX files may score slightly differently between the web app and CLI.

### Optional FastHTML server

If you prefer a Python-hosted UI (`Railway`, `Render`, `Fly.io`, or local), run [`fasthtml_app.py`](fasthtml_app.py):

```bash
uv sync --group anthropic --group web
uv run python fasthtml_app.py
```

## Development

```bash
uv sync --locked --group test --group anthropic --group web
uv run pytest tests/ -v                            # full suite + Python↔JS parity (80% branch coverage gate)
npm test                                           # site JS unit tests (Node 22+, no npm install needed)
npm run test:browser                               # headless Chromium smoke test (requires network)
```

CI runs on Python 3.10–3.12 with Node 22 via GitHub Actions. Use `--no-cov` for single-file pytest runs.
