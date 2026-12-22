# ATS Resume Checker

**Try it in your browser: [deven367.github.io/ats-resume-checker](https://deven367.github.io/ats-resume-checker/)**. Free, no install, and your resume stays on your device.

A simple CLI tool that scores your resume for ATS (Applicant Tracking System) compatibility, gives actionable feedback, and optionally asks an LLM for personalized next steps.

## Use it with an AI agent

Install the [skill](SKILL.md) for your agent with one line, from your workspace root.

**Claude Code**

```bash
curl -fsSL --create-dirs -o .claude/skills/ats-resume-checker/SKILL.md https://raw.githubusercontent.com/deven367/ats-resume-checker/main/SKILL.md
```

**Codex**

```bash
curl -fsSL --create-dirs -o .agents/skills/ats-resume-checker/SKILL.md https://raw.githubusercontent.com/deven367/ats-resume-checker/main/SKILL.md
```

Then ask the agent to check your resume. It scores the file locally with `uvx` (no clone or extra API key needed), explains the result and can edit your resume source and re-score it. The agent reads your resume text, so its provider sees it too.

**Without installing the skill**, paste this prompt into Claude Code, Codex or another coding agent:

```text
Score my resume at <path/to/resume.pdf> for ATS compatibility: follow the SKILL.md in https://github.com/deven367/ats-resume-checker and show me the most important fixes first.
```

## What it checks

| Check                | Weight | What it looks for                                   |
|----------------------|--------|-----------------------------------------------------|
| Contact Information  | 15     | Email, phone number, LinkedIn URL                   |
| Standard Sections    | 20     | Standalone Experience, Education, and Skills headings |
| Action Verbs         | 15     | Distinct, whole-word action verbs                   |
| Quantifiable Results | 15     | Achievement percentages, money, counts, and timings |
| Resume Length        | 10     | Word count (sweet spot: 300-800 words for 1 page)   |
| Formatting & ATS Tips| 15     | Bullet points, URLs, special characters             |
| Skills / Keywords    | 10     | Dedicated skills section with parseable keywords    |

Summary, Projects, and Certifications are optional. Section checks reuse the parser's
heading aliases; keyword-list credit is scoped to Skills content. Contact numbers,
dates, and numbers in links are not achievement metrics. Metric contexts are English.

## Installation

Requires Python 3.10+.

Run it without cloning, using [`uv`](https://docs.astral.sh/uv/):

```bash
uvx --from git+https://github.com/deven367/ats-resume-checker ats-check path/to/resume.pdf
```

This project is not on PyPI. The `ats-resume-checker` package there is unrelated, so keep the `--from` part.

From a clone:

```bash
# With uv (recommended)
uv sync

# Or with pip
pip install -e .
```

To also install the Anthropic provider:

```bash
uv sync --group anthropic
```

To run the simple web UI:

```bash
uv sync --group web
```

## Usage

```bash
# Rule-based check only (no API key needed)
ats-check path/to/resume.pdf
ats-check path/to/resume.docx

# Add LLM-powered next steps (requires OPENAI_API_KEY or ANTHROPIC_API_KEY)
ats-check resume.pdf --llm auto          # auto-detect provider from env
ats-check resume.pdf --llm openai        # force OpenAI (default: gpt-5.4)
ats-check resume.pdf --llm anthropic     # force Anthropic (default: claude-opus-4-6)

# Structured JSON for scripts and AI agents
ats-check resume.pdf --json
ats-check resume.pdf --json --include-text   # also include the extracted text and sections

# Run as a Python module
python -m ats_checker resume.pdf
```

### JSON output

`--json` prints one JSON object to stdout and nothing else:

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

- `--include-text` adds `text` (the full extracted text) and `sections` (a list of `title` and `content`). It requires `--json`.
- `sections_detected` is `["Resume"]` when no standard heading is recognized.
- With `--llm`, the LLM replaces the rule-based checks, so the object holds `file`, `provider`, `model` and `suggestions` (Markdown) instead of scores.
- If the resume cannot be analysed, the exit code is 1, stdout is empty and the last line of stderr is `{"error": "..."}` (`uvx` and the PDF library may log above it). Command-line usage mistakes, such as an unknown option, exit with code 2 and a plain-text message.

DOCX extraction includes tables, section headers/footers, and native Word list markers.

LLM prompts preserve complete section content when it fits the input limit.
Token-limit responses raise an explicit error instead of presenting a partial analysis
as complete; Anthropic feedback includes every text block.

## Web app (GitHub Pages)

[`site/`](site) is a static, 100% client-side version of the checker, published at
<https://deven367.github.io/ats-resume-checker/>. It has no server and no build step.

- **Offline score:** reads a PDF or DOCX in the browser and runs the same seven checks as the CLI. Tests compare both reports field by field.
- **AI review (optional):** calls OpenAI or Anthropic directly from the browser with your own key, then shows a critique and an optimized resume that you can preview, copy or download as Markdown. The rewrite is re-scored offline.
- **Privacy:** the API key is held in memory only, and each provider's key goes only to that provider. Your resume text is sent only when you run an AI review. A Content-Security-Policy limits connections to the two providers and jsDelivr, which serves the version-pinned, hash-checked PDF and DOCX readers.

To run it locally, serve the folder (ES modules do not load from `file://`):

```bash
python -m http.server -d site 8000   # then open http://localhost:8000
```

DOCX text inside Word content controls and tracked insertions is read by the web app but skipped
by the CLI's `python-docx` parser, so a few template-based resumes can score differently.

## Local web UI (FastHTML)

`fasthtml_app.py` is a minimal server-rendered frontend that runs the Python package.

```bash
.venv/bin/python fasthtml_app.py
```

The UI lets a user:

- choose OpenAI or Anthropic
- switch between a small set of supported models for that provider
- paste the matching API key
- upload a PDF or DOCX resume
- click **Analyze** for a full LLM ATS review and an optimized resume
- read Markdown feedback rendered server-side, with raw HTML and unsafe links disabled

Web API keys go directly to request-local SDK clients; the process environment is
unchanged. Parsing and provider calls run off the event loop. Python callers can pass
`api_key=` with an explicit provider; the CLI continues to use environment credentials.
Invalid provider/model selections and missing uploads return HTTP 400 with a safe retry
form. Selections are validated before resume extraction or provider calls.

Current default models:

- OpenAI: `gpt-5.4`
- Anthropic: `claude-opus-4-6`

## Deployment

### Static site on GitHub Pages

`.github/workflows/pages.yml` tests and publishes `site/` on every push to `main` that changes it,
and can be started by hand from the Actions tab. One-time setup: in the repository settings, open
**Pages** and set **Source** to **GitHub Actions**.

### FastHTML app on a Python host

`fasthtml_app.py` parses resumes and calls the providers on the server, so it needs a Python host
such as Railway, Render or Fly.io. It cannot run on GitHub Pages.

The FastHTML app does not serve local files. If static assets are added, mount a dedicated
asset directory with path-confined static serving; do not expose the working directory.

## Example output

```
╭──── ATS Score — resume.pdf ────╮
│          72 / 100              │
╰────────────────────────────────╯

  Contact Information  [10/15]
    ✓ Email address found.
    ✓ Phone number found.
    ✗ No LinkedIn profile link detected.
    → Add your LinkedIn profile URL (linkedin.com/in/yourname).

  ...

╭──── AI Next Steps (OpenAI / gpt-5.4) ────────╮
│                                               │
│  1. Add a 'Projects' section showcasing ...   │
│  2. Expand bullet points with more detail ... │
│  3. Replace em-dashes with plain hyphens ...  │
│                                               │
╰───────────────────────────────────────────────╯
```

## Development

```bash
# Run tests
uv sync --locked --group test --group anthropic --group web
uv run pytest tests/ -v
```

Tests run in CI on Python 3.10, 3.11, and 3.12 via GitHub Actions.
The suite includes the static site when [Node.js](https://nodejs.org/) 22+ is installed. To work on `site/`:

```bash
uv run pytest tests/test_site_parity.py --no-cov   # Python and JavaScript agree
npm test                                           # JavaScript unit tests only, no install needed
npm run test:browser                               # full check in headless Chromium (needs network)
```

Coverage is collected on every full run; CI fails below 80%. For a focused regression
run, use `--no-cov` so a single test module is not evaluated against the full-suite gate.
