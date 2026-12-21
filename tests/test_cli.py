"""Tests for the Typer CLI."""

from pathlib import Path
from unittest.mock import patch

from typer.testing import CliRunner

from ats_checker.cli import app
from ats_checker.llm import LLMResult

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
