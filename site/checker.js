/**
 * ATS resume checker: section parsing, rules and scoring.
 *
 * A faithful port of `ats_checker/parser.py` (headings) and `ats_checker/checker.py`
 * (rules). No DOM and no dependencies, so it runs in browsers and in Node.
 * `tests/test_site_parity.py` compares the full report with the Python one; change both together.
 */

// ---------------------------------------------------------------------------
// Python string semantics. JavaScript's \s, \w, \b and trim() differ outside ASCII.
// ---------------------------------------------------------------------------

const WS = "\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
const WORD = "\\p{L}\\p{N}_";
const WS_CHAR_RE = new RegExp(`[${WS}]`, "u");
const WS_RUN_RE = new RegExp(`[${WS}]+`, "gu");
const LINE_BREAK_RE = /\r\n|[\n\v\f\r\x1c-\x1e\x85\u2028\u2029]/;

/** `str.rstrip()` */
export function rstrip(text) {
  let end = text.length;
  while (end > 0 && WS_CHAR_RE.test(text[end - 1])) end -= 1;
  return text.slice(0, end);
}

/** `str.strip()` */
export function strip(text) {
  let start = 0;
  while (start < text.length && WS_CHAR_RE.test(text[start])) start += 1;
  return rstrip(text.slice(start));
}

/** `str.splitlines()` */
export function splitLines(text) {
  const lines = text.split(LINE_BREAK_RE);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** `len(text.split())` */
export function countWords(text) {
  return text.split(WS_RUN_RE).filter(Boolean).length;
}

// ---------------------------------------------------------------------------
// Section headings
// ---------------------------------------------------------------------------

const RAW_SECTION_HEADINGS = {
  "Professional Summary": [
    "summary",
    "objective",
    "profile",
    "about me",
    "professional summary",
  ],
  Experience: [
    "experience",
    "work history",
    "employment",
    "professional experience",
    "work experience",
    "employment history",
    "relevant experience",
    "work and leadership experience",
  ],
  Education: [
    "education",
    "academic",
    "qualifications",
    "degree",
    "education and training",
    "academic background",
  ],
  Skills: [
    "skills",
    "technical skills",
    "core competencies",
    "proficiencies",
    "skills and tools",
    "skills and interests",
    "technical skills and tools",
    "skills and competencies",
    "technical proficiencies",
  ],
  Projects: ["projects", "personal projects", "key projects"],
  Certifications: ["certifications", "certificates", "licenses"],
};

export function normalizeHeading(line) {
  return strip(line)
    .toLowerCase()
    .replaceAll("&", " and ")
    .replace(/:+$/, "")
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .join(" ");
}

export const SECTION_HEADINGS = new Map(
  Object.entries(RAW_SECTION_HEADINGS).map(([title, aliases]) => [
    title,
    new Set(aliases.map(normalizeHeading)),
  ]),
);

function headingTitle(normalized) {
  for (const [title, aliases] of SECTION_HEADINGS) {
    if (aliases.has(normalized)) return title;
  }
  return null;
}

/** Split resume text into `{ title, content }` sections based on common heading lines. */
export function splitResumeSections(text) {
  const sections = [];
  let title = "Header";
  let current = [];
  let foundHeading = false;

  const flush = () => {
    const content = strip(current.join("\n"));
    if (content) sections.push({ title, content });
  };

  for (const rawLine of splitLines(text)) {
    const line = strip(rawLine);
    const heading = headingTitle(normalizeHeading(line));
    if (heading) {
      foundHeading = true;
      flush();
      title = heading;
      current = [];
    } else if (line) {
      current.push(line);
    } else if (current.length && current[current.length - 1]) {
      current.push("");
    }
  }
  flush();

  if (!foundHeading && strip(text)) return [{ title: "Resume", content: strip(text) }];
  return sections;
}

// ---------------------------------------------------------------------------
// Patterns
// ---------------------------------------------------------------------------

const EMAIL_SOURCE = "[a-zA-Z0-9_.+\\-]+@[a-zA-Z0-9\\-]+\\.[a-zA-Z0-9\\-.]+";
const EMAIL_RE = new RegExp(EMAIL_SOURCE);
const EMAIL_ALL_RE = new RegExp(EMAIL_SOURCE, "g");
// Formatted US numbers, and international numbers with a country prefix.
const PHONE_RE = new RegExp(
  `(?<![${WORD}+])(?:` +
    "(?:\\+?1[ .\\t\\-]?)?(?:\\([0-9]{3}\\)[ .\\t\\-]?|[0-9]{3}[ .\\t\\-])[0-9]{3}[ .\\t\\-][0-9]{4}" +
    "|\\+[1-9][0-9]{7,14}" +
    "|\\+(?=(?:[ .\\t()\\-]*[0-9]){8})(?!(?:[ .\\t()\\-]*[0-9]){16})" +
    "[1-9][0-9]{0,2}(?:[ .\\t\\-](?:\\([0-9]{1,4}\\)|[0-9]+))+" +
    `)(?![${WORD}])`,
  "u",
);
const LINKEDIN_RE = new RegExp(`linkedin\\.com/in/[${WORD}\\-]+`, "iu");
const URL_RE = new RegExp(`https?://[^${WS}]+`, "gu");
const BULLET_GLYPHS = "•▪▸►●–—";
const BULLET_PREFIXES = new Set(`${BULLET_GLYPHS}-*`);
const UNUSUAL_CHARACTER_RE = new RegExp(`[^\\x00-\\x7F${BULLET_GLYPHS}’‘“”]`, "u");

export const REQUIRED_SECTIONS = ["Experience", "Education", "Skills"];
const OPTIONAL_SECTIONS = ["Professional Summary", "Projects", "Certifications"];

const ACTION_VERBS = [
  "achieved", "built", "created", "delivered", "designed", "developed",
  "drove", "enabled", "engineered", "established", "executed", "generated",
  "implemented", "improved", "increased", "initiated", "launched", "led",
  "managed", "mentored", "negotiated", "optimized", "orchestrated",
  "produced", "reduced", "resolved", "revamped", "scaled", "spearheaded",
  "streamlined", "supervised", "transformed",
];
const ACTION_VERB_RE = new RegExp(`(?<![${WORD}])(?:${ACTION_VERBS.join("|")})(?![${WORD}])`, "gu");

const METRIC_NUMBER = "\\p{Nd}+(?:,\\p{Nd}{3})*(?:\\.\\p{Nd}+)?[kmb]?\\+?";
const QUANTIFIER_RE = new RegExp(
  `(?<![${WORD}])team[${WS}]+of[${WS}]+${METRIC_NUMBER}(?![${WORD}])` +
    `|[$£€][${WS}]*${METRIC_NUMBER}(?![${WORD}])` +
    `|(?<![${WORD}])${METRIC_NUMBER}[${WS}]*(?:(?:junior|senior|github)[${WS}]+)?` +
    `(?:%|x(?![${WORD}])|(?:ms|seconds?|minutes?|hours?|days?|users?|requests?|clients?|` +
    "customers?|projects?|developers?|engineers?|people|members?|reports?|" +
    `stars?|employees?|teams?|tickets?|transactions?|servers?|services?)(?![${WORD}]))`,
  "giu",
);

// ---------------------------------------------------------------------------
// Individual checks
// ---------------------------------------------------------------------------

function result(name, maxScore) {
  return { name, score: 0, max_score: maxScore, passed: [], warnings: [], suggestions: [] };
}

function resumeHeadings(text) {
  return new Set(splitLines(text).map((line) => headingTitle(normalizeHeading(line))));
}

export function checkContactInfo(text) {
  const r = result("Contact Information", 15);

  if (EMAIL_RE.test(text)) {
    r.passed.push("Email address found.");
    r.score += 5;
  } else {
    r.warnings.push("No email address detected.");
    r.suggestions.push("Add a professional email address at the top of your resume.");
  }

  if (PHONE_RE.test(text)) {
    r.passed.push("Phone number found.");
    r.score += 5;
  } else {
    r.warnings.push("No phone number detected.");
    r.suggestions.push("Include a phone number so recruiters can reach you.");
  }

  if (LINKEDIN_RE.test(text)) {
    r.passed.push("LinkedIn URL found.");
    r.score += 5;
  } else {
    r.warnings.push("No LinkedIn profile link detected.");
    r.suggestions.push("Add your LinkedIn profile URL (linkedin.com/in/yourname).");
  }
  return r;
}

export function checkSections(text) {
  const r = result("Standard Sections", 20);
  const headings = resumeHeadings(text);
  let requiredFound = 0;

  for (const section of REQUIRED_SECTIONS) {
    if (headings.has(section)) {
      r.passed.push(`'${section}' section detected.`);
      requiredFound += 1;
    } else {
      r.warnings.push(`Missing '${section}' section.`);
      r.suggestions.push(`Consider adding a clearly labelled '${section}' section.`);
    }
  }
  for (const section of OPTIONAL_SECTIONS) {
    if (headings.has(section)) r.passed.push(`'${section}' section detected.`);
  }

  r.score = Math.round((requiredFound / REQUIRED_SECTIONS.length) * r.max_score);
  return r;
}

export function checkActionVerbs(text) {
  const r = result("Action Verbs", 15);
  const used = new Set(text.toLowerCase().match(ACTION_VERB_RE)).size;

  if (used >= 8) {
    r.score = 15;
    r.passed.push(`Great use of action verbs (${used} found).`);
  } else if (used >= 4) {
    r.score = 10;
    r.passed.push(`Decent action verb usage (${used} found).`);
    r.suggestions.push("Use more action verbs like: led, improved, built, scaled.");
  } else if (used >= 1) {
    r.score = 5;
    r.warnings.push(`Few action verbs found (${used}).`);
    r.suggestions.push(
      "Start bullet points with strong action verbs: achieved, delivered, optimized, etc.",
    );
  } else {
    r.warnings.push("No action verbs detected.");
    r.suggestions.push(
      "Rewrite bullet points to start with action verbs (e.g. 'Developed …', 'Led …').",
    );
  }
  return r;
}

export function checkQuantifiableResults(text) {
  const r = result("Quantifiable Results", 15);
  const metricText = text.replace(EMAIL_ALL_RE, " ").replace(URL_RE, " ");
  const matches = (metricText.match(QUANTIFIER_RE) ?? []).length;

  if (matches >= 5) {
    r.score = 15;
    r.passed.push(`Strong use of numbers/metrics (${matches} found).`);
  } else if (matches >= 2) {
    r.score = 10;
    r.passed.push(`Some metrics found (${matches}).`);
    r.suggestions.push(
      "Add more quantifiable results: percentages, dollar amounts, team sizes.",
    );
  } else {
    r.score = matches ? 5 : 0;
    r.warnings.push("Very few or no quantifiable results.");
    r.suggestions.push(
      "Quantify your impact: 'Reduced load time by 40%', 'Managed a team of 8', etc.",
    );
  }
  return r;
}

export function checkLength(text) {
  const r = result("Resume Length", 10);
  const words = countWords(text);

  if (words >= 300 && words <= 800) {
    r.score = 10;
    r.passed.push(`Good length (${words} words) — fits a 1-page resume.`);
  } else if (words >= 200 && words < 300) {
    r.score = 6;
    r.warnings.push(`Resume seems short (${words} words).`);
    r.suggestions.push("Expand your bullet points with more detail and accomplishments.");
  } else if (words > 800 && words <= 1200) {
    r.score = 7;
    r.passed.push(`Resume is on the longer side (${words} words) — fine for 2 pages if senior.`);
  } else if (words > 1200) {
    r.score = 4;
    r.warnings.push(`Resume may be too long (${words} words).`);
    r.suggestions.push("Trim to the most relevant experience — aim for 1-2 pages.");
  } else {
    r.score = 3;
    r.warnings.push(`Very short resume (${words} words).`);
    r.suggestions.push("Your resume appears very sparse. Add more content.");
  }
  return r;
}

export function checkFormattingHints(text) {
  const r = result("Formatting & ATS Tips", 15);

  const bullets = splitLines(strip(text)).filter((line) => BULLET_PREFIXES.has(strip(line)[0]));
  if (bullets.length >= 5) {
    r.score += 5;
    r.passed.push("Good use of bullet points.");
  } else {
    r.warnings.push("Few bullet points detected.");
    r.suggestions.push("Use bullet points to make content scannable for ATS and recruiters.");
  }

  if ((text.match(URL_RE) ?? []).length <= 5) {
    r.score += 5;
    r.passed.push("URL count looks reasonable.");
  } else {
    r.warnings.push("Many URLs detected — some ATS systems struggle with excessive links.");
    r.suggestions.push("Keep URLs to essentials: LinkedIn, portfolio, GitHub.");
  }

  if (!UNUSUAL_CHARACTER_RE.test(text)) {
    r.score += 5;
    r.passed.push("No unusual special characters found.");
  } else {
    r.warnings.push("Non-ASCII characters detected — some ATS parsers may misread them.");
    r.suggestions.push("Replace unusual symbols with plain-text equivalents.");
  }
  return r;
}

export function checkSkillsKeywords(text) {
  const r = result("Skills / Keywords", 10);

  if (resumeHeadings(text).has("Skills")) {
    r.score += 5;
    r.passed.push("Skills section found.");
  } else {
    r.warnings.push("No dedicated skills section found.");
    r.suggestions.push("Add a 'Skills' section listing your key technical and soft skills.");
  }

  const separators = splitResumeSections(text)
    .filter(({ title }) => title === "Skills")
    .reduce((total, { content }) => total + (content.match(/[,|]/g) ?? []).length, 0);
  if (separators >= 5) {
    r.score += 5;
    r.passed.push("Looks like skills/keywords are listed clearly.");
  } else {
    r.suggestions.push(
      "List skills as comma-separated keywords (e.g. Python, SQL, AWS) " +
        "so ATS systems can parse them.",
    );
  }
  return r;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

const ALL_CHECKS = [
  checkContactInfo,
  checkSections,
  checkActionVerbs,
  checkQuantifiableResults,
  checkLength,
  checkFormattingHints,
  checkSkillsKeywords,
];

/** Score resume text. Returns the same shape as `ats-check --json`, minus `file`. */
export function analyseResume(text) {
  const checks = ALL_CHECKS.map((check) => check(text));
  const sum = (key) => checks.reduce((total, check) => total + check[key], 0);
  return {
    overall_score: sum("score"),
    max_score: sum("max_score"),
    word_count: countWords(text),
    sections_detected: [...new Set(splitResumeSections(text).map(({ title }) => title))],
    checks,
  };
}
