/**
 * A small, safe Markdown renderer for model output.
 *
 * `parseMarkdown` returns a tree of `{ tag, attrs, children }` nodes and strings. `toDom` builds
 * elements from it with createElement and text nodes, so nothing is ever parsed as HTML: raw HTML
 * in the source shows up as text. Tags come from a fixed list, links must be http(s) or mailto,
 * and images become their alt text so that a reply cannot trigger a request.
 */

const TAGS = new Set([
  "h1", "h2", "h3", "h4", "h5", "h6", "p", "br", "hr", "ul", "ol", "li", "blockquote", "pre",
  "code", "strong", "em", "del", "a", "mark", "span", "div",
  "table", "thead", "tbody", "tr", "th", "td",
]);
const ATTRIBUTES = new Set(["href", "target", "rel", "start", "class"]);
const VOID_TAGS = new Set(["br", "hr"]);
const MAX_DEPTH = 12;
const MAX_SPAN = 4000; // longest inline span to look for, which bounds the work on bad input

export const node = (tag, children = [], attrs = {}) => ({ tag, attrs, children });

/** Return the URL when its scheme is allowed, else null. */
export function safeUrl(raw) {
  const url = raw.trim();
  return /^(?:https?:\/\/|mailto:)[^\s\x00-\x1f\x7f<>"]+$/i.test(url) ? url : null;
}

function link(url, children) {
  return node("a", children, { href: url, target: "_blank", rel: "noopener noreferrer nofollow" });
}

// ---------------------------------------------------------------------------
// Inline
// ---------------------------------------------------------------------------

const isSpace = (character) => character === undefined || /\s/.test(character);
const isWord = (character) => character !== undefined && /[\p{L}\p{N}_]/u.test(character);

/** Find `close` for the bracket at `start`, allowing nested pairs and escapes. */
function matchBracket(text, start, open, close) {
  let depth = 0;
  const end = Math.min(text.length, start + MAX_SPAN);
  for (let i = start; i < end; i += 1) {
    if (text[i] === "\\") i += 1;
    else if (text[i] === open) depth += 1;
    else if (text[i] === close && (depth -= 1) === 0) return i;
  }
  return -1;
}

/** Find the delimiter that closes emphasis opened just before `from`. */
function findCloser(text, from, delimiter) {
  const marker = delimiter[0];
  const end = Math.min(text.length, from + MAX_SPAN);
  for (let i = from; i < end; i += 1) {
    if (text[i] === "\\") {
      i += 1;
    } else if (text[i] === "`") {
      const close = text.indexOf("`", i + 1);
      if (close > 0 && close < end) i = close;
    } else if (text[i] === marker) {
      let run = 1;
      while (text[i + run] === marker) run += 1;
      const closes = !isSpace(text[i - 1]) && (marker !== "_" || !isWord(text[i + run]));
      // "***" closes both of `***a***`; a lone "*" never closes "**" and the reverse.
      if (closes && i > from && (run === delimiter.length || run === 3)) {
        return i + run - delimiter.length;
      }
      i += run - 1;
    }
  }
  return -1;
}

const EMPHASIS = { 1: "em", 2: "strong" };

export function parseInline(text, depth = 0) {
  const out = [];
  let plain = "";
  const push = (item) => {
    if (plain) out.push(plain);
    plain = "";
    if (item !== undefined) out.push(item);
  };

  let i = 0;
  while (i < text.length) {
    const character = text[i];

    if (character === "\\" && /[!-/:-@[-`{-~]/.test(text[i + 1] ?? "")) {
      plain += text[i + 1];
      i += 2;
      continue;
    }

    if (character === "\n") {
      plain = plain.trimEnd();
      push(node("br"));
      i += 1;
      continue;
    }

    if (character === "`") {
      const ticks = /^`+/.exec(text.slice(i, i + 50))[0];
      const close = text.indexOf(ticks, i + ticks.length);
      if (close > 0 && text[close + ticks.length] !== "`") {
        const code = text.slice(i + ticks.length, close).replace(/\n/g, " ");
        push(node("code", [code.trim() || code]));
        i = close + ticks.length;
      } else {
        plain += ticks;
        i += ticks.length;
      }
      continue;
    }

    if (character === "<") {
      const rest = text.slice(i, i + 2000);
      const lineBreak = /^<br\s*\/?>/i.exec(rest);
      if (lineBreak) {
        push(node("br"));
        i += lineBreak[0].length;
        continue;
      }
      const auto = /^<([^<>\s]+)>/.exec(rest);
      const url = auto && safeUrl(auto[1]);
      if (url) {
        push(link(url, [url.replace(/^mailto:/i, "")]));
        i += auto[0].length;
        continue;
      }
    }

    const image = character === "!" && text[i + 1] === "[";
    if ((character === "[" || image) && depth < MAX_DEPTH) {
      const start = image ? i + 1 : i;
      const labelEnd = matchBracket(text, start, "[", "]");
      if (labelEnd > 0 && text[labelEnd + 1] === "(") {
        const targetEnd = matchBracket(text, labelEnd + 1, "(", ")");
        if (targetEnd > 0) {
          const label = text.slice(start + 1, labelEnd);
          const target = text
            .slice(labelEnd + 2, targetEnd)
            .trim()
            .replace(/\s+(?:"[^"]*"|'[^']*')$/, "")
            .replace(/^<(.*)>$/, "$1");
          const url = safeUrl(target);
          if (image) {
            plain += label;
          } else if (url) {
            push(link(url, withoutLinks(parseInline(label, depth + 1))));
          } else {
            push();
            out.push(...parseInline(label, depth + 1)); // unsafe target: keep only the label
          }
          i = targetEnd + 1;
          continue;
        }
      }
    }

    if (character === "*" || character === "_" || character === "~") {
      let run = 1;
      while (text[i + run] === character) run += 1;
      const opens =
        !isSpace(text[i + run]) &&
        (character !== "_" || !isWord(text[i - 1])) &&
        (character === "~" ? run === 2 : run <= 3);
      if (opens && depth < MAX_DEPTH) {
        // "***a***" is <em> around <strong>.
        const size = run === 3 ? 1 : run;
        const close = findCloser(text, i + run, character.repeat(run));
        if (close > 0) {
          const inner = text.slice(i + size, close + run - size);
          const tag = character === "~" ? "del" : EMPHASIS[size];
          push(node(tag, parseInline(inner, depth + 1)));
          i = close + run;
          continue;
        }
      }
      plain += character.repeat(run);
      i += run;
      continue;
    }

    if ((character === "h" || character === "H") && !isWord(text[i - 1])) {
      const bare = /^https?:\/\/[^\s<>"`*|]+/i.exec(text.slice(i, i + 2000));
      if (bare) {
        let url = bare[0].replace(/[.,;:!?'\]]+$/, "");
        if (url.endsWith(")") && !url.includes("(")) url = url.replace(/\)+$/, "");
        if (safeUrl(url)) {
          push(link(url, [url]));
          i += url.length;
          continue;
        }
      }
    }

    plain += character;
    i += 1;
  }
  push();
  return out;
}

/** Links cannot nest: a URL used as a label stays text. */
function withoutLinks(nodes) {
  return nodes.flatMap((item) => {
    if (typeof item === "string") return [item];
    const children = withoutLinks(item.children);
    return item.tag === "a" ? children : [{ ...item, children }];
  });
}

// ---------------------------------------------------------------------------
// Blocks
// ---------------------------------------------------------------------------

const BLANK_RE = /^\s*$/;
const FENCE_RE = /^ {0,3}(`{3,}|~{3,})([^`]*)$/;
const HEADING_RE = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const RULE_RE = /^ {0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const QUOTE_RE = /^ {0,3}> ?/;
const LIST_RE = /^( *)([-*+•]|\d{1,9}[.)])([ \t]+)(?=\S)/;
const TABLE_RULE_RE = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;

const indentOf = (line) => line.length - line.trimStart().length;

function tableCells(line) {
  const cells = [""];
  const row = line.trim().replace(/^\|/, "");
  for (let i = 0; i < row.length; i += 1) {
    if (row[i] === "\\" && row[i + 1] === "|") {
      cells[cells.length - 1] += "|";
      i += 1;
    } else if (row[i] === "|") cells.push("");
    else cells[cells.length - 1] += row[i];
  }
  if (cells.length > 1 && !cells.at(-1).trim()) cells.pop();
  return cells.map((cell) => cell.trim());
}

function isTable(lines, i) {
  const rule = lines[i + 1];
  return (
    lines[i].includes("|") &&
    rule !== undefined &&
    rule.includes("|") &&
    rule.length < 1000 &&
    TABLE_RULE_RE.test(rule) &&
    tableCells(rule).length === tableCells(lines[i]).length
  );
}

const startsBlock = (line) =>
  FENCE_RE.test(line) || HEADING_RE.test(line) || RULE_RE.test(line) || QUOTE_RE.test(line) ||
  LIST_RE.test(line);

function parseList(lines, start, depth) {
  const first = LIST_RE.exec(lines[start]);
  const baseIndent = first[1].length;
  const ordered = /\d/.test(first[2]);
  const items = [];
  let i = start;

  while (i < lines.length) {
    const match = LIST_RE.exec(lines[i]);
    if (!match || match[1].length > baseIndent + 1 || /\d/.test(match[2]) !== ordered) break;
    if (match[1].length < baseIndent || RULE_RE.test(lines[i])) break;
    const content = [lines[i].slice(match[0].length)];
    const contentIndent = match[0].length;
    i += 1;
    // Deeper-indented lines belong to this item, across blank lines.
    while (i < lines.length) {
      if (BLANK_RE.test(lines[i])) {
        let next = i + 1;
        while (next < lines.length && BLANK_RE.test(lines[next])) next += 1;
        if (next >= lines.length || indentOf(lines[next]) < baseIndent + 2) break;
        content.push("");
        i = next;
      } else if (indentOf(lines[i]) >= baseIndent + 2) {
        content.push(lines[i].slice(Math.min(indentOf(lines[i]), contentIndent)));
        i += 1;
      } else break;
    }
    const blocks = parseBlocks(content, depth + 1);
    if (blocks[0]?.tag === "p") blocks.splice(0, 1, ...blocks[0].children);
    items.push(node("li", blocks));

    let next = i;
    while (next < lines.length && BLANK_RE.test(lines[next])) next += 1;
    if (next < lines.length && LIST_RE.test(lines[next])) i = next;
  }

  const number = ordered ? parseInt(first[2], 10) : 1;
  const attrs = number === 1 ? {} : { start: String(number) };
  return { block: node(ordered ? "ol" : "ul", items, attrs), next: i };
}

function parseBlocks(lines, depth) {
  if (depth > MAX_DEPTH) return [node("p", [lines.join("\n")])];
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (BLANK_RE.test(line)) {
      i += 1;
      continue;
    }

    const fence = FENCE_RE.exec(line);
    if (fence) {
      const code = [];
      i += 1;
      while (i < lines.length) {
        const close = lines[i].trim();
        if (close.startsWith(fence[1]) && !close.replaceAll(fence[1][0], "")) break;
        code.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push(node("pre", [node("code", [code.join("\n")])]));
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      const title = (heading[2] ?? "").trimEnd().replace(/(?:^|[ \t])#+$/, "").trim();
      blocks.push(node(`h${heading[1].length}`, parseInline(title)));
      i += 1;
      continue;
    }

    if (RULE_RE.test(line)) {
      blocks.push(node("hr"));
      i += 1;
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const quoted = [];
      while (i < lines.length && QUOTE_RE.test(lines[i])) {
        quoted.push(lines[i].replace(QUOTE_RE, ""));
        i += 1;
      }
      blocks.push(node("blockquote", parseBlocks(quoted, depth + 1)));
      continue;
    }

    if (LIST_RE.test(line)) {
      const { block, next } = parseList(lines, i, depth);
      blocks.push(block);
      i = next;
      continue;
    }

    if (isTable(lines, i)) {
      const row = (cells, tag) => node("tr", cells.map((cell) => node(tag, parseInline(cell))));
      const head = tableCells(line);
      const body = [];
      i += 2;
      while (i < lines.length && lines[i].includes("|") && !BLANK_RE.test(lines[i])) {
        const cells = tableCells(lines[i]);
        body.push(row(head.map((_, column) => cells[column] ?? ""), "td"));
        i += 1;
      }
      blocks.push(node("table", [node("thead", [row(head, "th")]), node("tbody", body)]));
      continue;
    }

    const paragraph = [];
    while (i < lines.length && !BLANK_RE.test(lines[i])) {
      if (paragraph.length && (startsBlock(lines[i]) || isTable(lines, i))) break;
      paragraph.push(lines[i].trim());
      i += 1;
    }
    blocks.push(node("p", parseInline(paragraph.join("\n"))));
  }
  return blocks;
}

/** Parse Markdown into a node tree. Single line breaks are kept, as resumes rely on them. */
export function parseMarkdown(source) {
  return parseBlocks(source.replace(/\r\n?/g, "\n").replace(/\t/g, "    ").split("\n"), 0);
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

function check({ tag, attrs }) {
  if (!TAGS.has(tag)) throw new Error(`Unexpected tag: ${tag}`);
  const entries = Object.entries(attrs).filter(([name]) => ATTRIBUTES.has(name));
  return entries.filter(([name, value]) => name !== "href" || safeUrl(value));
}

/** Build a DocumentFragment. */
export function toDom(nodes, document) {
  const fragment = document.createDocumentFragment();
  for (const item of nodes) {
    if (typeof item === "string") {
      fragment.append(document.createTextNode(item));
      continue;
    }
    const attributes = check(item);
    const element = document.createElement(item.tag);
    for (const [name, value] of attributes) element.setAttribute(name, value);
    element.append(toDom(item.children, document));
    fragment.append(element);
  }
  return fragment;
}

const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
const escape = (text) => text.replace(/[&<>"']/g, (character) => ESCAPES[character]);

/** Serialize the same tree as escaped HTML. The page uses `toDom`; tests use this. */
export function toHtml(nodes) {
  return nodes
    .map((item) => {
      if (typeof item === "string") return escape(item);
      const attributes = check(item)
        .map(([name, value]) => ` ${name}="${escape(value)}"`)
        .join("");
      if (VOID_TAGS.has(item.tag)) return `<${item.tag}${attributes}>`;
      return `<${item.tag}${attributes}>${toHtml(item.children)}</${item.tag}>`;
    })
    .join("");
}
