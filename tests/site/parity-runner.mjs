/** Bridge for tests/test_site_parity.py: JSON on stdin, results from the site modules on stdout. */

import { readFileSync } from "node:fs";
import { analyseResume, splitResumeSections } from "../../site/checker.js";
import { buildFullAnalysisPrompt, formatResumeForPrompt, isoDate } from "../../site/llm.js";
import { docxPartsToText, validateFile } from "../../site/parser.js";
import { SAMPLE_RESUME } from "../../site/sample.js";
import { parseXml } from "./mini-dom.mjs";

const attempt = (run) => {
  try {
    return run();
  } catch (error) {
    return { error: error.message };
  }
};

const input = JSON.parse(readFileSync(0, "utf8"));
const output = {
  reports: (input.texts ?? []).map(analyseResume),
  sections: (input.texts ?? []).map((text) =>
    splitResumeSections(text).map(({ title, content }) => [title, content]),
  ),
  formatted: (input.prompts ?? []).map(({ text, limit }) => formatResumeForPrompt(text, limit)),
  docx: (input.docx ?? []).map((parts) => docxPartsToText(parts, parseXml)),
  files: (input.files ?? []).map((file) => attempt(() => validateFile(file))),
  today: isoDate(new Date()),
  system: buildFullAnalysisPrompt("Resume").system,
  sample: SAMPLE_RESUME,
};
process.stdout.write(JSON.stringify(output));
