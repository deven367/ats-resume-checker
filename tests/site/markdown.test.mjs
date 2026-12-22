import assert from "node:assert/strict";
import { test } from "node:test";
import { parseMarkdown, safeUrl, toHtml } from "../../site/markdown.js";
import { countPlaceholders, markdownToPlainText, resumePreview } from "../../site/resume-view.js";

const render = (source) => toHtml(parseMarkdown(source));

test("hostile input never becomes markup, a script or a request", () => {
  const attacks = [
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    "<svg/onload=alert(1)>",
    "<iframe src=//evil.example></iframe>",
    "[x](javascript:alert(1))",
    "[x](JaVaScRiPt:alert(1))",
    "[x]( javascript:alert(1) )",
    "[x](java\tscript:alert(1))",
    "[x](\x01javascript:alert(1))",
    "[x](javascript&#58;alert(1))",
    "[x](data:text/html;base64,PHNjcmlwdD4=)",
    "[x](vbscript:msgbox)",
    "[x](//evil.example)",
    "[x](file:///etc/passwd)",
    "<javascript:alert(1)>",
    "![x](https://evil.example/pixel.png)",
    '[x](https://ok.example/"onmouseover="alert(1))',
    '[x](https://ok.example "title\\" onclick=alert(1)")',
    "```html\n<script>alert(1)</script>\n```",
    "`<img src=x onerror=alert(1)>`",
    "| <b>a</b> | b |\n|---|---|\n| <script>x</script> | y |",
    "# <img src=x onerror=alert(1)>",
    "- <a href='javascript:alert(1)'>x</a>",
  ];
  const allowed =
    /<\/?(?:h[1-6]|p|br|hr|ul|ol|li|blockquote|pre|code|strong|em|del|table|thead|tbody|tr|th|td)>|<ol start="\d+">|<a href="(?:https?:\/\/|mailto:)[^"<>]*" target="_blank" rel="noopener noreferrer nofollow">|<\/a>/g;
  for (const attack of attacks) {
    const html = render(attack);
    assert.doesNotMatch(html.replace(allowed, ""), /[<>"]/, `${attack} -> ${html}`);
    assert.doesNotMatch(html, /href="(?!https?:|mailto:)/i, attack);
  }
  assert.equal(render("[x](javascript:alert(1))"), "<p>x</p>");
  assert.equal(render("![x](https://evil.example/p.png)"), "<p>x</p>");
  assert.equal(render("<b>hi</b>"), "<p>&lt;b&gt;hi&lt;/b&gt;</p>");
});

test("safeUrl allows only http, https and mailto", () => {
  assert.equal(safeUrl(" https://a.example/b?c=1#d "), "https://a.example/b?c=1#d");
  assert.equal(safeUrl("mailto:a@b.example"), "mailto:a@b.example");
  for (const url of ["javascript:1", "data:,x", "/x", "x.example", "https://a b", "https://", ""]) {
    assert.equal(safeUrl(url), null, url);
  }
});

test("inline formatting", () => {
  const link = (url, text) =>
    `<a href="${url}" target="_blank" rel="noopener noreferrer nofollow">${text}</a>`;
  for (const [source, expected] of [
    ["**a** *b* __c__ _d_ ~~e~~", "<strong>a</strong> <em>b</em> <strong>c</strong> <em>d</em> <del>e</del>"],
    ["***a***", "<em><strong>a</strong></em>"],
    ["**a *b* c**", "<strong>a <em>b</em> c</strong>"],
    ["*a **b** c*", "<em>a <strong>b</strong> c</em>"],
    ["snake_case_name 2 * 3 * 4 **", "snake_case_name 2 * 3 * 4 **"],
    ["\\*a\\* `**b**`", "*a* <code>**b**</code>"],
    ["a\nb<br>c", "a<br>b<br>c"],
    ["[Jane](https://a.example/x_(y))", link("https://a.example/x_(y)", "Jane")],
    ["see https://a.example/x.", `see ${link("https://a.example/x", "https://a.example/x")}.`],
    ["[https://a.example](https://a.example)", link("https://a.example", "https://a.example")],
    ["R&D [add metric]", "R&amp;D [add metric]"],
  ]) {
    assert.equal(render(source), `<p>${expected}</p>`, source);
  }
});

test("blocks", () => {
  for (const [source, expected] of [
    ["# A #\ntext\n## B", "<h1>A</h1><p>text</p><h2>B</h2>"],
    ["text\n- a\n- b\n\nmore", "<p>text</p><ul><li>a</li><li>b</li></ul><p>more</p>"],
    ["- a\n  - b\n    - c\n- d", "<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li><li>d</li></ul>"],
    ["1. a\n   - b\n\n2. c", "<ol><li>a<ul><li>b</li></ul></li><li>c</li></ol>"],
    ["3) a", '<ol start="3"><li>a</li></ol>'],
    ["- a\n**Role**", "<ul><li>a</li></ul><p><strong>Role</strong></p>"],
    ["> a\n> b", "<blockquote><p>a<br>b</p></blockquote>"],
    ["a\n\n---\n\nb", "<p>a</p><hr><p>b</p>"],
    ["```js\n# x\n```\ny", "<pre><code># x</code></pre><p>y</p>"],
    ["| a | b |\n|:--|--:|\n| 1 |", "<table><thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>1</td><td></td></tr></tbody></table>"],
    ["a | b\n---", "<p>a | b</p><hr>"],
  ]) {
    assert.equal(render(source), expected, source);
  }
});

test("pathological input finishes quickly", () => {
  const started = performance.now();
  for (const piece of ["[", "![", "*", "**a ", "_a", "`", "> ", "- ", "|", "<", "\\", "[a](", "~~a", "  - a\n", "#", " "]) {
    render(piece.repeat(60_000 / piece.length));
  }
  assert.ok(performance.now() - started < 8000, `${performance.now() - started} ms`);
});

test("resume preview marks contact details, role rows and placeholders", () => {
  const html = toHtml(resumePreview(
    "# Jane\na@b.example | Austin\n\n## Experience\n**Analyst, Acme** | 2020 - 2022\n- Led work [add metric]",
  ));
  assert.equal(
    html,
    '<h1>Jane</h1><p class="contact">a@b.example | Austin</p><h2>Experience</h2>' +
      '<div class="role"><strong>Analyst, Acme</strong><span>2020 - 2022</span></div>' +
      "<ul><li>Led work <mark>[add metric]</mark></li></ul>",
  );
});

test("plain text for re-scoring drops syntax and placeholders", () => {
  const markdown =
    "# Jane\n[LinkedIn](https://linkedin.com/in/jane)\n\n---\n## Experience\n**Acme**\n- Led [add metric: 40%] work";
  assert.equal(
    markdownToPlainText(markdown),
    "Jane\nLinkedIn https://linkedin.com/in/jane\n\n\nExperience\nAcme\n- Led  work",
  );
  assert.equal(countPlaceholders(markdown), 1);
});
