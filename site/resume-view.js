/** Resume-specific helpers for the optimized Markdown. Pure, so they run in Node tests. */

import { node, parseMarkdown } from "./markdown.js";

/** Gaps the model leaves for the candidate, such as "[add metric]". Links are not matched. */
const PLACEHOLDER_SOURCE =
  "\\[(?:add|insert|your|specify|include|enter|metric|number|x+)\\b[^\\]\\n]{0,200}\\](?!\\()";

export function countPlaceholders(markdown) {
  return (markdown.match(new RegExp(PLACEHOLDER_SOURCE, "gi")) ?? []).length;
}

/** Plain text for the offline scorer. Placeholders are dropped so they never earn points. */
export function markdownToPlainText(markdown) {
  return markdown
    .replace(new RegExp(PLACEHOLDER_SOURCE, "gi"), "")
    .replace(/^ {0,3}#{1,6}[ \t]+/gm, "")
    .replace(/^ {0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gm, "")
    .replace(/\[([^\]\n]{1,500})\]\(((?:https?:\/\/|mailto:)[^\s)]{1,2000})\)/gi, (_, label, url) =>
      url.includes(label) ? url : `${label} ${url}`,
    )
    .replace(/\*\*|__/g, "");
}

function markPlaceholders(nodes) {
  return nodes.flatMap((item) => {
    if (typeof item !== "string") return [{ ...item, children: markPlaceholders(item.children) }];
    return item
      .split(new RegExp(`(${PLACEHOLDER_SOURCE})`, "gi"))
      .map((part, index) => (index % 2 ? node("mark", [part]) : part))
      .filter((part) => part !== "");
  });
}

/** Turn "**Role, Company** | dates" into a row with the dates on the right. */
function roleRow(line) {
  const [first, second, ...rest] = line;
  if (first?.tag !== "strong" || typeof second !== "string") return null;
  const match = /^\s*(?:\||·|—|–)\s*(\S[\s\S]*)$/.exec(second);
  return match && node("div", [first, node("span", [match[1], ...rest])], { class: "role" });
}

function splitLines(children) {
  const lines = [[]];
  for (const item of children) {
    if (item.tag === "br") lines.push([]);
    else lines[lines.length - 1].push(item);
  }
  return lines;
}

/** Parse an optimized resume and add the classes used by the document preview. */
export function resumePreview(markdown) {
  const out = [];
  for (const block of markPlaceholders(parseMarkdown(markdown))) {
    if (block.tag !== "p") {
      out.push(block);
    } else if (out.length === 1 && out[0].tag === "h1") {
      out.push({ ...block, attrs: { class: "contact" } });
    } else {
      let paragraph = [];
      const flush = () => {
        if (paragraph.length) out.push(node("p", paragraph));
        paragraph = [];
      };
      for (const line of splitLines(block.children)) {
        const role = roleRow(line);
        if (role) {
          flush();
          out.push(role);
        } else {
          if (paragraph.length) paragraph.push(node("br"));
          paragraph.push(...line);
        }
      }
      flush();
    }
  }
  return out;
}
