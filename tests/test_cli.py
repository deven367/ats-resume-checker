"""Tests for the Typer CLI."""

import json
import re
from io import StringIO
from pathlib import Path
from unittest.mock import patch

import pytest
from docx import Document
from rich.console import Console
from typer.testing import CliRunner

from ats_checker.cli import app
from ats_checker.llm import LLMResult
from ats_checker.parser import LEGACY_DOC_ERROR

runner = CliRunner()


def test_help():
    result = runner.invoke(app, ["--help"])
    assert result.exit_code == 0
    assert "Analyse a resume" in result.output


def test_file_not_found():
    result = runner.invoke(app, ["nonexistent.pdf"])
    assert result.exit_code == 1
    assert "File not found" in result.output


def test_missing_path_with_markup_prints_literally(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    result = runner.invoke(app, ["missing[/red]/resume [final].pdf"])
    assert result.exit_code == 1
    assert "missing[/red]/resume [final].pdf" in result.output


def test_unsupported_extension(tmp_path: Path):
    f = tmp_path / "resume.txt"
    f.write_text("hello")
    result = runner.invoke(app, [str(f)])
    assert result.exit_code == 1
    assert "Only PDF and DOCX" in result.output


def test_legacy_doc_has_conversion_guidance(tmp_path):
    legacy = tmp_path / "resume.DOC"
    legacy.write_bytes(b"legacy Word document")
    result = runner.invoke(app, [str(legacy)])
    assert result.exit_code == 1
    assert "Please convert to .docx or PDF" in result.output


def test_successful_check(sample_docx: Path):
    result = runner.invoke(app, [str(sample_docx)])
    assert result.exit_code == 0
    assert "ATS Score" in result.output
    assert "Score Breakdown" in result.output


@patch("ats_checker.llm.get_full_analysis", return_value=LLMResult("OpenAI", "gpt-5.4", "Feedback"))
def test_both_report_titles_print_filename_literally(mock_analysis, sample_docx):
    resume = sample_docx.rename(sample_docx.with_name("Resume [final].docx"))
    for options in ([], ["--llm", "openai"]):
        result = runner.invoke(app, [str(resume), *options])
        assert result.exit_code == 0
        assert resume.name in result.output
    mock_analysis.assert_called_once()


@patch("ats_checker.cli.extract_text", side_effect=ValueError("Cannot parse [/red] [final]"))
def test_file_read_error_prints_literally(mock_extract, sample_docx):
    result = runner.invoke(app, [str(sample_docx)])
    assert result.exit_code == 1
    assert "Cannot parse [/red] [final]" in result.output
    mock_extract.assert_called_once()


@patch("ats_checker.cli._run_llm")
def test_no_llm_skips_llm(mock_run_llm, sample_docx: Path):
    """Without --llm, the regex checker runs and LLM is never called."""
    result = runner.invoke(app, [str(sample_docx)])
    assert result.exit_code == 0
    assert "Score Breakdown" in result.output
    mock_run_llm.assert_not_called()


def test_invalid_llm_value(sample_docx: Path):
    result = runner.invoke(app, [str(sample_docx), "--llm", "[/red]"])
    assert result.exit_code == 1
    assert "Invalid --llm value '[/red]'" in result.output


@patch("ats_checker.cli._run_llm")
def test_llm_auto_calls_run_llm(mock_run_llm, sample_docx: Path):
    result = runner.invoke(app, [str(sample_docx), "--llm", "auto"])
    assert result.exit_code == 0
    mock_run_llm.assert_called_once()
    _, _, provider_flag = mock_run_llm.call_args[0]
    assert provider_flag == "auto"


@patch("ats_checker.cli._run_llm")
def test_llm_openai_calls_run_llm(mock_run_llm, sample_docx: Path):
    result = runner.invoke(app, [str(sample_docx), "--llm", "openai"])
    assert result.exit_code == 0
    _, _, provider_flag = mock_run_llm.call_args[0]
    assert provider_flag == "openai"


@patch("ats_checker.cli._run_llm")
def test_llm_anthropic_calls_run_llm(mock_run_llm, sample_docx: Path):
    result = runner.invoke(app, [str(sample_docx), "--llm", "anthropic"])
    assert result.exit_code == 0
    _, _, provider_flag = mock_run_llm.call_args[0]
    assert provider_flag == "anthropic"


@patch("ats_checker.cli._run_llm")
def test_llm_mode_skips_regex(mock_run_llm, sample_docx: Path):
    """When --llm is used, the regex-based Score Breakdown should NOT appear."""
    result = runner.invoke(app, [str(sample_docx), "--llm", "auto"])
    assert result.exit_code == 0
    assert "Score Breakdown" not in result.output


@patch("ats_checker.llm.get_full_analysis")
def test_llm_failure_exits_nonzero(mock_get_full_analysis, sample_docx: Path):
    mock_get_full_analysis.side_effect = RuntimeError("provider unavailable [final] [/red]")
    result = runner.invoke(app, [str(sample_docx), "--llm", "auto"])
    assert result.exit_code == 1
    assert "LLM error: provider unavailable [final] [/red]" in result.output


# --- JSON output -----------------------------------------------------------

REPORT_KEYS = ["file", "overall_score", "max_score", "word_count", "sections_detected", "checks"]
LLM_KEYS = ["file", "provider", "model", "suggestions"]


@pytest.fixture()
def rich_output():
    """Swap in a terminal-like console so any Rich output in JSON mode is caught."""
    buffer = StringIO()
    with patch("ats_checker.cli.console", Console(file=buffer, force_terminal=True)):
        yield buffer


@pytest.fixture()
def good_docx(tmp_path: Path, good_resume_text: str) -> Path:
    filepath = tmp_path / "good.docx"
    doc = Document()
    for line in good_resume_text.splitlines():
        doc.add_paragraph(line)
    doc.save(str(filepath))
    return filepath


def _json_ok(rich_output, *args) -> dict:
    result = runner.invoke(app, [*map(str, args), "--json"])
    assert result.exit_code == 0
    assert result.stderr == ""
    assert "\x1b" not in result.stdout
    assert rich_output.getvalue() == ""
    return json.loads(result.stdout)


def _json_error(rich_output, *args) -> str:
    result = runner.invoke(app, [*map(str, args), "--json"])
    assert result.exit_code == 1
    assert result.stdout == ""
    assert rich_output.getvalue() == ""
    # Libraries may log to stderr first, so the error must fit on the last line.
    payload = json.loads(result.stderr.splitlines()[-1])
    assert list(payload) == ["error"]
    return payload["error"]


def test_json_report(rich_output, good_docx):
    payload = _json_ok(rich_output, good_docx)
    assert list(payload) == REPORT_KEYS
    assert payload["file"] == "good.docx"
    assert payload["max_score"] == 100
    assert payload["word_count"] > 100
    assert payload["sections_detected"] == [
        "Header", "Professional Summary", "Experience", "Education",
        "Skills", "Projects", "Certifications",
    ]
    assert len(payload["checks"]) == 7
    assert payload["overall_score"] == sum(c["score"] for c in payload["checks"])
    assert payload["checks"][0] == {
        "name": "Contact Information",
        "score": 15,
        "max_score": 15,
        "passed": ["Email address found.", "Phone number found.", "LinkedIn URL found."],
        "warnings": [],
        "suggestions": [],
    }


def test_json_sections_detected_are_distinct(rich_output, sample_docx):
    text = "Jane\nWork Experience\nBuilt it.\nSkills\nSQL\nRelevant Experience\nLed it."
    with patch("ats_checker.cli.extract_text", return_value=text):
        payload = _json_ok(rich_output, sample_docx, "--include-text")
    assert payload["sections_detected"] == ["Header", "Experience", "Skills"]
    assert [s["title"] for s in payload["sections"]] == [
        "Header", "Experience", "Skills", "Experience",
    ]


def test_json_without_recognized_headings(rich_output, sample_docx, bare_resume_text):
    with patch("ats_checker.cli.extract_text", return_value=bare_resume_text):
        payload = _json_ok(rich_output, sample_docx)
    assert payload["sections_detected"] == ["Resume"]


def test_json_include_text(rich_output, sample_docx):
    payload = _json_ok(rich_output, sample_docx, "--include-text")
    assert list(payload) == [*REPORT_KEYS, "text", "sections"]
    assert payload["text"].startswith("Jane Doe\njane@example.com")
    assert payload["sections"] == [
        {"title": "Header", "content": "Jane Doe\njane@example.com | (555) 999-0000"},
        {"title": "Experience", "content": "- Built an API that handled 1M requests."},
    ]


def test_json_preserves_markup_ansi_and_unicode(rich_output, sample_docx):
    resume = sample_docx.rename(sample_docx.with_name("Résumé [final].docx"))
    text = 'José [red]"quoted"[/red] \x1b[31m → naïve'
    with patch("ats_checker.cli.extract_text", return_value=text):
        payload = _json_ok(rich_output, resume, "--include-text")
    assert payload["file"] == "Résumé [final].docx"
    assert payload["text"] == text


def test_include_text_requires_json(sample_docx):
    result = runner.invoke(app, [str(sample_docx), "--include-text"])
    assert result.exit_code == 1
    assert "--include-text requires --json" in result.output
    assert "Score Breakdown" not in result.output


def test_json_missing_file(rich_output, tmp_path):
    missing = tmp_path / "missing [final].pdf"
    assert _json_error(rich_output, missing) == f"File not found: {missing}"


def test_json_legacy_doc(rich_output, tmp_path):
    legacy = tmp_path / "resume.doc"
    legacy.write_bytes(b"legacy Word document")
    assert _json_error(rich_output, legacy) == LEGACY_DOC_ERROR


def test_json_unsupported_format(rich_output, tmp_path):
    notes = tmp_path / "resume.txt"
    notes.write_text("hello")
    assert _json_error(rich_output, notes) == "Only PDF and DOCX files are supported."


@pytest.mark.parametrize("name", ["corrupt.pdf", "corrupt.docx"])
def test_json_unreadable_file(rich_output, tmp_path, name):
    corrupt = tmp_path / name
    corrupt.write_bytes(b"not a real document")
    assert _json_error(rich_output, corrupt).startswith("Error reading file: ")


def test_json_empty_text(rich_output, tmp_path):
    empty = tmp_path / "empty.docx"
    Document().save(str(empty))
    assert _json_error(rich_output, empty) == "Could not extract any text from the file."


@patch("ats_checker.llm.get_full_analysis")
def test_json_invalid_llm(mock_analysis, rich_output, sample_docx):
    error = _json_error(rich_output, sample_docx, "--llm", "[/red]")
    assert error == "Invalid --llm value '[/red]'. Choose from: anthropic, auto, openai."
    mock_analysis.assert_not_called()


@patch("ats_checker.llm.get_full_analysis", return_value=LLMResult("OpenAI", "gpt-5.4", "## Fix\n- a"))
@pytest.mark.parametrize(("flag", "provider"), [("auto", None), ("openai", "openai")])
def test_json_llm(mock_analysis, rich_output, sample_docx, flag, provider):
    payload = _json_ok(rich_output, sample_docx, "--llm", flag)
    assert payload == dict(zip(LLM_KEYS, ["resume.docx", "OpenAI", "gpt-5.4", "## Fix\n- a"]))
    assert mock_analysis.call_args.kwargs == {"provider": provider}


@patch("ats_checker.llm.get_full_analysis", return_value=LLMResult("OpenAI", "gpt-5.4", "Feedback"))
def test_json_llm_include_text(mock_analysis, rich_output, sample_docx):
    payload = _json_ok(rich_output, sample_docx, "--llm", "openai", "--include-text")
    assert list(payload) == [*LLM_KEYS, "text", "sections"]
    assert [s["title"] for s in payload["sections"]] == ["Header", "Experience"]


@patch("ats_checker.llm.get_full_analysis", side_effect=RuntimeError("no key [/red]\nset one"))
def test_json_llm_failure(mock_analysis, rich_output, sample_docx):
    error = _json_error(rich_output, sample_docx, "--llm", "auto")
    assert error == "LLM error: no key [/red]\nset one"


# --- Agent skill -----------------------------------------------------------

def test_skill_has_valid_frontmatter():
    skill = (Path(__file__).parents[1] / "SKILL.md").read_text(encoding="utf-8")
    match = re.match(r"---\n(.*?)\n---\n", skill, re.DOTALL)
    assert match
    fields = dict(line.split(": ", 1) for line in match[1].splitlines())
    assert fields["name"] == "ats-resume-checker"
    assert fields["description"].strip()
    # An unquoted ": " inside a value is invalid YAML.
    assert ": " not in fields["description"]
