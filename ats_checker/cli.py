"""CLI entry point for ATS Resume Checker."""

from __future__ import annotations

import json
from contextlib import nullcontext
from pathlib import Path
from typing import NoReturn, Optional

import typer
from rich.console import Console
from rich.markdown import Markdown
from rich.markup import escape
from rich.panel import Panel
from rich.table import Table
from rich.text import Text

from .checker import ATSReport, CheckResult, analyse_resume, report_to_dict
from .parser import LEGACY_DOC_ERROR, extract_text, split_resume_sections

app = typer.Typer(help="ATS Resume Checker — score and improve your resume.")
console = Console()


def _fail(message: str, *, json_output: bool, label: str = "") -> NoReturn:
    """Report an error and exit 1: one line of JSON on stderr, or Rich text on stdout."""
    if json_output:
        typer.echo(json.dumps({"error": f"{label}: {message}" if label else message}), err=True)
    else:
        console.print(f"[red]{label or 'Error'}:[/red] {escape(message)}")
    raise typer.Exit(code=1)


def _status(message: str, *, json_output: bool):
    """Show a spinner, except in JSON mode where stdout carries only the payload."""
    return nullcontext() if json_output else console.status(message)


def _score_color(score: int) -> str:
    if score >= 75:
        return "green"
    if score >= 50:
        return "yellow"
    return "red"


def _render_check(check: CheckResult) -> None:
    pct = round(check.score / check.max_score * 100) if check.max_score else 0
    color = _score_color(pct)

    header = Text()
    header.append(f"  {check.name}  ", style="bold")
    header.append(f"[{check.score}/{check.max_score}]", style=f"bold {color}")
    console.print(header)

    for msg in check.passed:
        console.print(f"    [green]✓[/green] {msg}")
    for msg in check.warnings:
        console.print(f"    [red]✗[/red] {msg}")
    for msg in check.suggestions:
        console.print(f"    [yellow]→[/yellow] {msg}")
    console.print()


def _render_report(report: ATSReport, filepath: Path) -> None:
    color = _score_color(report.overall_score)

    console.print()
    console.print(
        Panel(
            f"[bold {color}]{report.overall_score} / 100[/bold {color}]",
            title=f"ATS Score — {escape(filepath.name)}",
            border_style=color,
            expand=False,
        )
    )
    console.print()

    for check in report.checks:
        _render_check(check)

    # Summary table
    table = Table(title="Score Breakdown", show_lines=True)
    table.add_column("Check", style="bold")
    table.add_column("Score", justify="center")
    table.add_column("Max", justify="center")
    for check in report.checks:
        pct = round(check.score / check.max_score * 100) if check.max_score else 0
        c = _score_color(pct)
        table.add_row(check.name, f"[{c}]{check.score}[/{c}]", str(check.max_score))
    table.add_row("[bold]Total[/bold]", f"[bold {color}]{report.overall_score}[/bold {color}]", "100")
    console.print(table)
    console.print()


@app.command()
def check(
    resume: Path = typer.Argument(..., help="Path to resume file (PDF or DOCX)."),
    llm: Optional[str] = typer.Option(
        None,
        help=(
            "Get AI-powered next steps. "
            "Pass 'openai', 'anthropic', or 'auto' (picks whichever key is set). "
            "Requires OPENAI_API_KEY or ANTHROPIC_API_KEY env var."
        ),
    ),
    json_output: bool = typer.Option(
        False, "--json", help="Output structured JSON for scripts and AI agents."
    ),
    include_text: bool = typer.Option(
        False,
        "--include-text",
        help="Include extracted resume text and detected sections in --json output.",
    ),
) -> None:
    """Analyse a resume for ATS compatibility and suggest improvements."""
    if include_text and not json_output:
        _fail("--include-text requires --json.", json_output=json_output)

    suffix = resume.suffix.lower()
    if suffix == ".doc":
        _fail(LEGACY_DOC_ERROR, json_output=json_output)

    if not resume.exists():
        _fail(f"File not found: {resume}", json_output=json_output)

    if suffix not in (".pdf", ".docx"):
        _fail("Only PDF and DOCX files are supported.", json_output=json_output)

    with _status("Parsing resume…", json_output=json_output):
        try:
            text = extract_text(resume)
        except Exception as exc:
            _fail(str(exc), json_output=json_output, label="Error reading file")

    if not text.strip():
        _fail("Could not extract any text from the file.", json_output=json_output)

    if llm is not None:
        _valid = {"openai", "anthropic", "auto"}
        if llm not in _valid:
            _fail(
                f"Invalid --llm value '{llm}'. Choose from: {', '.join(sorted(_valid))}.",
                json_output=json_output,
            )

    if json_output:
        _emit_json(text, resume, llm, include_text=include_text)
    elif llm is not None:
        _run_llm(text, resume, llm)
    else:
        _render_report(analyse_resume(text), resume)


def _get_llm_result(resume_text: str, provider_flag: str, *, json_output: bool):
    from .llm import get_full_analysis

    provider = None if provider_flag == "auto" else provider_flag

    with _status("Asking LLM to analyse resume…", json_output=json_output):
        try:
            return get_full_analysis(resume_text, provider=provider)
        except Exception as exc:
            _fail(str(exc), json_output=json_output, label="LLM error")


def _emit_json(
    resume_text: str, filepath: Path, provider_flag: str | None, *, include_text: bool
) -> None:
    payload: dict = {"file": filepath.name}
    if provider_flag is None:
        payload |= report_to_dict(analyse_resume(resume_text), resume_text)
    else:
        result = _get_llm_result(resume_text, provider_flag, json_output=True)
        payload |= {
            "provider": result.provider,
            "model": result.model,
            "suggestions": result.suggestions,
        }
    if include_text:
        payload["text"] = resume_text
        payload["sections"] = [
            {"title": title, "content": content}
            for title, content in split_resume_sections(resume_text)
        ]
    typer.echo(json.dumps(payload, indent=2))


def _run_llm(resume_text: str, filepath: Path, provider_flag: str) -> None:
    result = _get_llm_result(resume_text, provider_flag, json_output=False)

    console.print()
    console.print(
        Panel(
            Markdown(result.suggestions),
            title=escape(f"ATS Analysis — {filepath.name}  ({result.provider} / {result.model})"),
            border_style="cyan",
        )
    )


def main() -> None:
    app()


if __name__ == "__main__":
    main()
