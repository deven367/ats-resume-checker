"""The static site (site/*.js) must score and parse resumes exactly like the Python package."""

from __future__ import annotations

import json
import os
import random
import shutil
import subprocess
import zipfile
from datetime import datetime
from pathlib import Path

import pytest
from docx import Document
from docx.enum.style import WD_STYLE_TYPE

from ats_checker.checker import analyse_resume, report_to_dict
from ats_checker.llm import DEFAULT_MODELS, MODEL_OPTIONS, _format_resume_for_prompt
from ats_checker.parser import LEGACY_DOC_ERROR, extract_text, split_resume_sections

from .conftest import BARE_RESUME, GOOD_RESUME

ROOT = Path(__file__).resolve().parent.parent
NODE = shutil.which("node")
if NODE is None and not os.getenv("CI"):
    pytest.skip("Node.js is not installed", allow_module_level=True)


def run_site(**payload) -> dict:
    process = subprocess.run(
        [NODE, str(ROOT / "tests" / "site" / "parity-runner.mjs")],
        input=json.dumps(payload), capture_output=True, encoding="utf-8", timeout=60,
    )
    assert process.returncode == 0, process.stderr
    return json.loads(process.stdout)


def assert_reports_match(texts: list[str]) -> None:
    result = run_site(texts=texts)
    for text, report, sections in zip(texts, result["reports"], result["sections"], strict=True):
        assert report == report_to_dict(analyse_resume(text), text), repr(text)
        assert sections == [list(section) for section in split_resume_sections(text)], repr(text)


STRONG_RESUME = GOOD_RESUME + "- Reduced cloud spend by 30% across 12 services.\n" + "word " * 250
ALIASED_RESUME = """\
José Núñez
jose@example.com | +44 20 7946 0958 | https://www.linkedin.com/in/josé-núñez

WORK EXPERIENCE:
• Led a team of 6 engineers and cut costs by $1.5M+
▪ Delivered the client’s “internal” portal for 2,000 users
▸ Built 3 services — each under 120ms
► Scaled to 10M requests
● Mentored 4 junior developers

Academic Background
BSc Informatics

Skills & Interests
Python | SQL | Docker | Go | Rust | chess
"""


@pytest.mark.parametrize(
    "text",
    [
        pytest.param(STRONG_RESUME, id="strong"),
        pytest.param(GOOD_RESUME, id="good"),
        pytest.param(BARE_RESUME, id="minimal"),
        pytest.param(ALIASED_RESUME, id="aliases-bullets-quotes"),
        pytest.param("", id="empty"),
        pytest.param(" \n\t\n", id="blank"),
    ],
)
def test_reports_match_python(text):
    assert_reports_match([text])


def test_strong_resume_is_actually_strong():
    assert run_site(texts=[STRONG_RESUME])["reports"][0]["overall_score"] >= 95


def test_every_heading_alias_matches_python():
    from ats_checker.parser import _RAW_SECTION_HEADINGS

    aliases = [alias for group in _RAW_SECTION_HEADINGS.values() for alias in group]
    assert_reports_match([
        variant
        for alias in aliases
        for variant in (
            f"{alias.upper()}:\nPython, SQL, Go, C, R, Lua",
            f"  ## {alias.title().replace(' And ', ' & ')} ::\nx",
            f"My {alias}\nx",
        )
    ])


def test_contact_edge_cases_match_python():
    phones = [
        "2019 2020 2021", "2019-2020-2021", "ID 12345678", "ID 1234567890", "1555-123-45678",
        "(555) 123-4567", "555-123-4567", "555.123.4567", "1-555-123-4567", "+1 555 123 4567",
        "+44 20 7946 0958", "+442079460958", "+49 (30) 123456", "+33 1 23 45 67 89",
        "+91 98765 43210", "+1234567", "+1234567890123456", "+12 34 56 78 90 12 34 56",
        "é555-123-4567", "555-123-4567é", "x+1 555 123 4567", "(555)123-4567", "555\u00a0123\u00a04567",
    ]
    others = [
        "LINKEDIN.COM/IN/JANE", "linkedin.com/in/", "linkedin.com/in/-", "linkedin.com/in/é",
        "a@b.c", "a@b", "first.last+tag@sub-domain.example.co.uk", "@example.com",
    ]
    assert_reports_match([f"Phone: {phone}" for phone in phones] + others)


def test_metric_and_verb_edge_cases_match_python():
    metrics = [
        "team of 8", "Team  of\n12", "steam of 8", "team of 8x", "$50K", "$ 1,000,000", "£3.5m", "€9bn",
        "30%", "30 %", "3.5x", "3xl", "10M+ requests/day", "2000 clients", "4 junior engineers",
        "500+ GitHub stars", "800ms", "800 msec", "1,2 users", "1,234 users", "v2 users", "٣٠%",
        "https://example.com/30%25", "jane30%@example.com", "30%\u20284 teams", "5 users5 teams",
    ]
    verbs = ["led", "LED Led led", "skilled", "ledger", "led_", "éled", "led-by", "Built/scaled", "ſcaled"]
    assert_reports_match(metrics + verbs + ["\n".join(metrics[:count]) for count in range(1, 8)])


def test_length_boundaries_match_python():
    counts = (0, 1, 199, 200, 299, 300, 800, 801, 1200, 1201)
    assert_reports_match(["word " * count for count in counts])


def test_formatting_edge_cases_match_python():
    lines = [f"{glyph} Delivered client’s ‘internal’ and “external” work" for glyph in "•▪▸►●–—-*"]
    assert_reports_match([
        *["\n".join([line] * 5) for line in lines],
        "\n".join(["• x"] * 4),
        "• Delivered a project ★", "naïve café", "emoji 🎉", "nbsp\u00a0here", "\ufeffSkills\nx",
        *["https://a.example/x " * count for count in (5, 6)],
    ])


def test_random_documents_match_python():
    """Assemble awkward fragments and separators, including Unicode spaces and line breaks."""
    rng = random.Random(20261221)
    fragments = [
        "Experience", "EDUCATION:", "Skills & Tools", "Projects", "Profile", "- Led 3 teams", "• Built it",
        "jane@example.com", "+49 (30) 123456", "555 123 4567", "linkedin.com/in/jane", "$5k", "40%",
        "a, b, c | d", "2019-2021", "https://example.com/a?b=1", "Reduced", "optimized", "team of 9",
        "“quoted”", "→", "é", "İstanbul", "ΣΑΣ", "🎉", "12 users", "1,000,000 requests", "x",
    ]
    separators = [" ", "\n", "\n\n", "\r\n", "\r", "\t", "\u00a0", "\u2028", "\x0b", "\x0c", "\x1c", "\x1f",
                  "\x85", "\u3000", "\ufeff", "", " \n "]
    assert_reports_match([
        "".join(rng.choice(fragments) + rng.choice(separators) for _ in range(rng.randint(1, 60)))
        for _ in range(500)
    ])


def test_prompt_formatting_matches_python():
    long_resume = "Experience\n" + "Developed reliable APIs. 🎉\n" * 3000 + "Skills\nPython, SQL"
    prompts = [{"text": GOOD_RESUME, "limit": 50_000}, {"text": long_resume, "limit": 50_000}]
    prompts += [
        {"text": text, "limit": limit}
        for text in (GOOD_RESUME, ALIASED_RESUME, long_resume, "x" * 400, "One. Two! Three? " * 40)
        for limit in (10, 40, 150, 300, 777, 1200)
    ]
    formatted = run_site(prompts=prompts)["formatted"]
    for prompt, actual in zip(prompts, formatted, strict=True):
        assert actual == _format_resume_for_prompt(prompt["text"], prompt["limit"]), prompt["limit"]
        assert len(actual) <= prompt["limit"]


def test_prompt_uses_todays_local_date():
    before = str(datetime.now().date())
    result = run_site()
    assert result["today"] in {before, str(datetime.now().date())}
    assert result["system"].startswith(f"It is {result['today']} and you are an expert career coach")


def test_default_models_match_python():
    source = (ROOT / "site" / "llm.js").read_text(encoding="utf-8")
    for provider, models in MODEL_OPTIONS.items():
        assert models[0] == DEFAULT_MODELS[provider]
        assert f"defaultModels: {json.dumps(models)}" in source


def test_sample_resume_scores_as_advertised():
    sample = run_site()["sample"]
    report = analyse_resume(sample)
    assert report.overall_score == 78
    assert sum(check.score == check.max_score for check in report.checks) == 3
    assert_reports_match([sample])


def test_file_validation():
    limit = 10 * 1024 * 1024
    names = [("a.pdf", limit), ("A.DOCX", 1), ("old.DOC", 1), ("a.txt", 1), ("a.pdf", limit + 1)]
    result = run_site(files=[{"name": name, "size": size} for name, size in names])["files"]
    assert result == [
        ".pdf", ".docx",
        {"error": LEGACY_DOC_ERROR},
        {"error": "Unsupported file type: .txt. Use PDF or DOCX."},
        {"error": "Resume exceeds the 10 MiB upload limit."},
    ]


# --- DOCX extraction -------------------------------------------------------------------------


def docx_parts(path: Path) -> dict[str, str]:
    with zipfile.ZipFile(path) as archive:
        return {
            name: archive.read(name).decode("utf-8")
            for name in archive.namelist() if name.endswith((".xml", ".rels"))
        }


def test_docx_extraction_matches_python(tmp_path):
    doc = Document()
    section = doc.sections[0]
    section.header.paragraphs[0].text = "jane@example.com"
    section.first_page_header.paragraphs[0].text = "First page"
    section.footer.paragraphs[0].text = "Portfolio: example.com"
    doc.add_paragraph("Experience")
    doc.add_paragraph("  R&D <lead>\tand\nmore  ")
    doc.add_paragraph("")
    table = doc.add_table(rows=4, cols=3)
    table.cell(0, 0).merge(table.cell(0, 1)).text = "Reduced latency by 30%."
    table.cell(1, 0).merge(table.cell(3, 0)).text = "Vertical"
    table.cell(1, 1).merge(table.cell(2, 2)).text = "Block"
    table.cell(3, 1).text = "Skills"
    table.cell(3, 2).add_table(rows=1, cols=1).cell(0, 0).text = "Python, SQL"
    style = doc.styles.add_style("Resume Bullet", WD_STYLE_TYPE.PARAGRAPH)
    style.base_style = doc.styles["List Bullet"]
    doc.add_paragraph("Delivered APIs", style=style)
    doc.add_paragraph("Numbered", style="List Number")
    plain = doc.add_paragraph("Education", style=style)
    plain._p.get_or_add_pPr().get_or_add_numPr().get_or_add_numId().val = 0
    doc.add_section().footer.is_linked_to_previous = False
    doc.sections[1].footer.paragraphs[0].text = "Second footer"
    doc.add_paragraph("BS Computer Science")
    path = tmp_path / "resume.docx"
    doc.save(path)

    expected = extract_text(path)
    assert run_site(docx=[docx_parts(path)])["docx"] == [expected]
    assert expected.count("Vertical") == expected.count("Block") == 1
    assert "- Delivered APIs" in expected and "- Education" not in expected


def test_docx_reads_content_controls_and_insertions_but_not_deletions(tmp_path):
    """Word templates keep text in content controls, which python-docx skips; the site reads them."""
    path = tmp_path / "resume.docx"
    Document().save(path)
    parts = docx_parts(path)
    body = (
        "<w:sdt><w:sdtContent><w:p><w:r><w:t>Jane Doe</w:t></w:r></w:p></w:sdtContent></w:sdt>"
        "<w:p><w:ins><w:r><w:t>new</w:t></w:r></w:ins><w:del><w:r><w:delText>old</w:delText></w:r></w:del></w:p>"
    )
    start = parts["word/document.xml"].index("<w:body>") + len("<w:body>")
    parts["word/document.xml"] = (
        parts["word/document.xml"][:start] + body + parts["word/document.xml"][start:]
    )
    assert run_site(docx=[parts])["docx"] == ["Jane Doe\nnew"]


# --- JavaScript unit tests and static guarantees ---------------------------------------------


def test_site_unit_tests_pass():
    files = sorted(str(path) for path in (ROOT / "tests" / "site").glob("*.test.mjs"))
    assert files
    process = subprocess.run(
        [NODE, "--test", *files], cwd=ROOT, capture_output=True, encoding="utf-8", timeout=120,
    )
    assert process.returncode == 0, process.stdout + process.stderr


def test_site_never_parses_strings_as_html_or_stores_keys():
    for path in (ROOT / "site").glob("*.js"):
        source = path.read_text(encoding="utf-8")
        for sink in ("innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval("):
            assert sink not in source, f"{sink} in {path.name}"
        for store in ("sessionStorage", "document.cookie", "indexedDB"):
            assert store not in source, f"{store} in {path.name}"
        if path.name != "theme.js":
            assert "localStorage" not in source, f"localStorage in {path.name}"


def test_site_never_suggests_the_unrelated_pypi_package():
    page = (ROOT / "site" / "index.html").read_text(encoding="utf-8")
    assert "uvx --from git+https://github.com/deven367/ats-resume-checker ats-check" in page
    assert "uvx ats-resume-checker" not in page
