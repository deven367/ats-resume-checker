import assert from "node:assert/strict";
import { test } from "node:test";
import { fileExtension, pdfItemsToText } from "../../site/parser.js";

const item = (str, x, y, width = str.length * 5, size = 10) => ({
  str, width, height: size, transform: [size, 0, 0, size, x, y],
});

test("PDF runs become lines in reading order", () => {
  const items = [
    item("Skills", 40, 600, 30),
    item("Jane", 40, 700, 22),
    item("Doe", 65, 700.4, 16),
    { str: "", hasEOL: true, width: 0, height: 0, transform: [1, 0, 0, 1, 90, 700] },
    item("Python, SQL", 40, 586),
    item("Experience", 40, 660),
    { type: "beginMarkedContent" },
    item("2020", 400, 646),
    item("Analyst", 40, 645),
  ];
  assert.equal(pdfItemsToText(items), "Jane Doe\nExperience\nAnalyst 2020\nSkills\nPython, SQL");
});

test("a word split into several runs is not broken by spaces", () => {
  assert.equal(pdfItemsToText([item("Exper", 40, 700, 25), item("ience", 65.2, 700, 25)]), "Experience");
  assert.equal(pdfItemsToText([item("a ", 40, 700, 8), item(" ", 48, 700, 3), item("b", 51, 700, 5)]), "a b");
});

test("a superscript stays on its line", () => {
  const items = [item("Informatics", 40, 700, 55), item("1", 95, 704, 4, 8), item("Skills", 40, 688)];
  assert.equal(pdfItemsToText(items), "Informatics1\nSkills");
});

test("an empty page yields no text", () => {
  assert.equal(pdfItemsToText([]), "");
  assert.equal(pdfItemsToText([item("  ", 1, 1)]), "");
});

test("fileExtension", () => {
  assert.equal(fileExtension("My.Resume.PDF"), ".pdf");
  assert.equal(fileExtension("resume"), "");
  assert.equal(fileExtension(".pdf"), "");
});
