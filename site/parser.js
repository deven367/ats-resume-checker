/**
 * Resume text extraction for PDF and DOCX, in the browser.
 *
 * The exported `pdfItemsToText` and `docxPartsToText` are pure, so they are tested in Node
 * against the Python parser. The PDF and ZIP libraries load on first use from jsDelivr at a
 * pinned version, and the browser refuses them unless their SHA-384 hash matches.
 */

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const LEGACY_DOC_ERROR =
  "Legacy .doc files are unsupported. Please convert to .docx or PDF.";

const CDN = "https://cdn.jsdelivr.net/npm";
const PDFJS = `${CDN}/pdfjs-dist@4.10.38`;
const LIBRARIES = {
  pdf: {
    url: `${PDFJS}/build/pdf.min.mjs`,
    integrity: "sha384-+0ti2moQlmLN7WZHE2RHIf5lV8hHxhxEalN0il3YZceG26fUPyOkR0hp9daxk1i7",
  },
  pdfWorker: {
    url: `${PDFJS}/build/pdf.worker.min.mjs`,
    integrity: "sha384-ToeVvShCxKc6CEvhHeMt0Q8A06pSPDbAlngO9nokrDmh914gk/pYd0N7D0a4Lz2o",
  },
  zip: {
    url: `${CDN}/jszip@3.10.1/dist/jszip.min.js`,
    integrity: "sha384-+mbV2IY1Zk/X1p/nWllGySJSUN8uMs+gUAN10Or95UBH0fpj6GfKgPmgC5EXieXG",
  },
};

// ---------------------------------------------------------------------------
// File validation
// ---------------------------------------------------------------------------

export function fileExtension(name) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot).toLowerCase() : "";
}

/** Return ".pdf" or ".docx", or throw a message that is safe to show the user. */
export function validateFile({ name, size }) {
  const extension = fileExtension(name);
  if (extension === ".doc") throw new Error(LEGACY_DOC_ERROR);
  if (extension !== ".pdf" && extension !== ".docx") {
    throw new Error(`Unsupported file type: ${extension || "none"}. Use PDF or DOCX.`);
  }
  if (size > MAX_FILE_BYTES) {
    throw new Error(`Resume exceeds the ${MAX_FILE_BYTES / (1024 * 1024)} MiB upload limit.`);
  }
  return extension;
}

// ---------------------------------------------------------------------------
// PDF: positioned text runs -> lines
// ---------------------------------------------------------------------------

const LINE_TOLERANCE = 3; // points; the same as pdfplumber's default y_tolerance
const ASCENT = 0.78; // typical height of a glyph above its baseline, as a fraction of font size
const SPACE_FACTOR = 0.15; // gap, as a fraction of the font size, that separates two words

/**
 * Rebuild reading-order lines from pdf.js text items. Like pdfplumber, runs whose tops sit
 * within a few points of each other form one line, so headings stay on their own lines even when the PDF
 * draws its text out of order.
 */
export function pdfItemsToText(items) {
  const runs = items
    .filter((item) => item.str)
    .map(({ str, transform, width, height }) => {
      const size = height || Math.hypot(transform[2], transform[3]);
      return { str, x: transform[4], top: transform[5] + size * ASCENT, width, size };
    })
    .sort((a, b) => b.top - a.top);

  const lines = [];
  let previousTop = Infinity;
  for (const run of runs) {
    if (previousTop - run.top > LINE_TOLERANCE) lines.push([]);
    lines[lines.length - 1].push(run);
    previousTop = run.top;
  }

  return lines
    .map((line) => {
      let text = "";
      let end = null;
      for (const run of line.sort((a, b) => a.x - b.x)) {
        if (end !== null && run.x - end > run.size * SPACE_FACTOR) text += " ";
        text += run.str;
        end = Math.max(end ?? -Infinity, run.x + run.width);
      }
      return text.replace(/\s+/g, " ").trim();
    })
    .filter(Boolean)
    .join("\n");
}

// ---------------------------------------------------------------------------
// DOCX: WordprocessingML -> lines
// ---------------------------------------------------------------------------

// Wrappers whose content is part of the visible document. Deleted text (w:del) is not here.
// python-docx skips these wrappers, but Word's own resume templates keep text in w:sdt.
const TRANSPARENT = new Set(["sdt", "sdtContent", "ins", "moveTo", "smartTag", "customXml"]);

function* elements(node) {
  for (const child of node?.childNodes ?? []) {
    if (child.nodeType === 1) yield child;
  }
}

/** Child elements, looking through transparent wrappers. */
function* contentElements(node) {
  for (const child of elements(node)) {
    if (TRANSPARENT.has(child.localName)) yield* contentElements(child);
    else yield child;
  }
}

function child(node, ...path) {
  for (const name of path) {
    node = [...elements(node)].find((element) => element.localName === name);
    if (!node) return null;
  }
  return node;
}

function attr(node, name) {
  for (const attribute of node?.attributes ?? []) {
    if (attribute.localName === name) return attribute.value;
  }
  return null;
}

function runText(run) {
  let text = "";
  for (const node of elements(run)) {
    switch (node.localName) {
      case "t":
        text += node.textContent;
        break;
      case "tab":
      case "ptab":
        text += "\t";
        break;
      case "br":
        if ((attr(node, "type") ?? "textWrapping") === "textWrapping") text += "\n";
        break;
      case "cr":
        text += "\n";
        break;
      case "noBreakHyphen":
        text += "-";
        break;
    }
  }
  return text;
}

export function docxParagraphText(paragraph) {
  let text = "";
  for (const node of contentElements(paragraph)) {
    if (node.localName === "r") text += runText(node);
    else if (node.localName === "hyperlink") text += docxParagraphText(node);
  }
  return text;
}

/** Index `word/styles.xml` by style id. The default paragraph style is stored under null. */
function readStyles(root) {
  const styles = new Map();
  for (const style of elements(root)) {
    if (style.localName !== "style") continue;
    styles.set(attr(style, "styleId"), style);
    const isDefault = ["1", "true", "on"].includes(attr(style, "default"));
    if (isDefault && attr(style, "type") === "paragraph") styles.set(null, style);
  }
  return styles;
}

/** True for native Word list paragraphs, numbered directly or through their style chain. */
function isListParagraph(paragraph, styles) {
  const properties = child(paragraph, "pPr");
  let numbering = child(properties, "numPr");
  let style = styles.get(attr(child(properties, "pStyle"), "val")) ?? styles.get(null);
  const seen = new Set();
  while (!numbering && style && !seen.has(style)) {
    seen.add(style);
    numbering = child(style, "pPr", "numPr");
    style = styles.get(attr(child(style, "basedOn"), "val") ?? undefined);
  }
  if (!numbering) return false;
  const id = attr(child(numbering, "numId"), "val");
  return id === null || Number(id) !== 0; // numId 0 switches inherited numbering off
}

/** Lines of a body, header, footer or table cell, in document order. */
export function* docxLines(container, styles = new Map()) {
  for (const block of contentElements(container)) {
    if (block.localName === "p") {
      const text = docxParagraphText(block).trim();
      if (text) yield isListParagraph(block, styles) ? `- ${text}` : text;
    } else if (block.localName === "tbl") {
      const rows = [...contentElements(block)].filter((row) => row.localName === "tr");
      for (const [index, row] of rows.entries()) {
        for (const cell of contentElements(row)) {
          if (cell.localName !== "tc") continue;
          // A continued vertical merge repeats the cell above it, which was already read.
          const merge = child(cell, "tcPr", "vMerge");
          if (index > 0 && merge && attr(merge, "val") !== "restart") continue;
          yield* docxLines(cell, styles);
        }
      }
    }
  }
}

function readRelationships(parts, parseXml, partPath) {
  const slash = partPath.lastIndexOf("/") + 1;
  const folder = partPath.slice(0, slash);
  const xml = parts[`${folder}_rels/${partPath.slice(slash)}.rels`];
  if (!xml) return [];
  return [...elements(parseXml(xml).documentElement)].map((relationship) => {
    const target = attr(relationship, "Target") ?? "";
    return {
      id: attr(relationship, "Id"),
      type: (attr(relationship, "Type") ?? "").split("/").pop(),
      path: target.startsWith("/") ? target.slice(1) : folder + target,
    };
  });
}

/**
 * Extract text from the XML parts of a DOCX file: headers, then the body, then footers.
 *
 * @param {Record<string, string>} parts XML source by ZIP path, e.g. "word/document.xml"
 * @param {(xml: string) => Document} parseXml
 */
export function docxPartsToText(parts, parseXml) {
  const packageRelationships = readRelationships(parts, parseXml, "");
  const mainPath =
    packageRelationships.find(({ type }) => type === "officeDocument")?.path ??
    "word/document.xml";
  if (!parts[mainPath]) throw new Error("This file is not a valid Word document.");

  const root = (path) => (parts[path] ? parseXml(parts[path]).documentElement : null);
  const relationships = readRelationships(parts, parseXml, mainPath);
  const styles = readStyles(root(relationships.find(({ type }) => type === "styles")?.path));
  const body = child(root(mainPath), "body");
  const sections = [...elements(body)]
    .map((block) => (block.localName === "sectPr" ? block : child(block, "pPr", "sectPr")))
    .filter(Boolean);

  const linked = (kind) =>
    sections.flatMap((section) =>
      ["default", "first", "even"].flatMap((type) => {
        const reference = [...elements(section)].find(
          (node) => node.localName === kind && (attr(node, "type") ?? "default") === type,
        );
        const path = relationships.find(({ id }) => id === attr(reference, "id"))?.path;
        return reference && path ? [...docxLines(root(path), styles)] : [];
      }),
    );

  return [
    ...linked("headerReference"),
    ...docxLines(body, styles),
    ...linked("footerReference"),
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Browser glue
// ---------------------------------------------------------------------------

/** Fetch a pinned library, verify its hash and return a same-origin URL for it. */
async function verifiedUrl({ url, integrity }) {
  let response;
  try {
    response = await fetch(url, { integrity, credentials: "omit", referrerPolicy: "no-referrer" });
  } catch {
    response = null;
  }
  if (!response?.ok) {
    throw new Error(
      "Could not load the document reader from cdn.jsdelivr.net. " +
        "Check your connection or content blocker and try again.",
    );
  }
  return URL.createObjectURL(new Blob([await response.text()], { type: "text/javascript" }));
}

/** Cache a loader, but let the next file retry after a failure. */
function once(load) {
  let promise = null;
  return () => {
    promise ??= load().catch((error) => {
      promise = null;
      throw error;
    });
    return promise;
  };
}

const loadPdfjs = once(async () => {
  const [libraryUrl, workerUrl] = await Promise.all([
    verifiedUrl(LIBRARIES.pdf),
    verifiedUrl(LIBRARIES.pdfWorker),
  ]);
  const pdfjs = await import(libraryUrl);
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
  return pdfjs;
});

const loadZip = once(async () => {
  await import(await verifiedUrl(LIBRARIES.zip)); // a UMD bundle: it sets window.JSZip
  return globalThis.JSZip;
});

async function extractPdf(data) {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({
    data,
    isEvalSupported: false,
    cMapUrl: `${PDFJS}/cmaps/`, // character maps for some CJK fonts, fetched only if needed
    cMapPacked: true,
    verbosity: 0,
  });
  try {
    const pdf = await task.promise;
    const pages = [];
    for (let number = 1; number <= pdf.numPages; number += 1) {
      const page = await pdf.getPage(number);
      pages.push(pdfItemsToText((await page.getTextContent()).items));
      page.cleanup();
    }
    return pages.filter(Boolean).join("\n");
  } catch (error) {
    if (error?.name === "PasswordException") {
      throw new Error("This PDF is password-protected. Export an unlocked copy and try again.");
    }
    throw new Error("Could not read this PDF. It may be damaged; try exporting it again.");
  } finally {
    await task.destroy();
  }
}

function parseXmlInBrowser(xml) {
  const parsed = new DOMParser().parseFromString(xml, "application/xml");
  if (parsed.getElementsByTagName("parsererror").length) throw new Error("Invalid XML.");
  return parsed;
}

async function extractDocx(data) {
  const JSZip = await loadZip();
  try {
    const zip = await JSZip.loadAsync(data);
    const names = Object.keys(zip.files).filter((name) => /\.(xml|rels)$/i.test(name));
    const sources = await Promise.all(names.map((name) => zip.file(name)?.async("string") ?? ""));
    const parts = Object.fromEntries(names.map((name, index) => [name, sources[index]]));
    return docxPartsToText(parts, parseXmlInBrowser);
  } catch {
    throw new Error("Could not read this DOCX. It may be damaged or password-protected.");
  }
}

/** Extract text from a browser `File`. Rejected files are never read. */
export async function extractText(file) {
  const extension = validateFile(file);
  const data = await file.arrayBuffer();
  const text = await (extension === ".pdf" ? extractPdf(data) : extractDocx(data));
  if (!text.trim()) {
    throw new Error(
      "Could not extract any text from the file. " +
        "Scanned or image-only resumes need a text-based export.",
    );
  }
  return text;
}
