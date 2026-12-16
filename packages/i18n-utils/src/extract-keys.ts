/**
 * Translation key extraction from source text: the same matching `scan-translations` uses to decide
 * which locale keys the code uses. Its own entry so `apps/web` can check a set of source files against a
 * locale subset (the link-survey subset, ENG-8007) without pulling in the scanner's file and ICU code.
 */

// Patterns to match translation keys
const TRANSLATION_PATTERNS = [
  // Pattern: t("key") or t('key')
  /\bt\s*\(\s*["'](?<temp1>[^"']+)["']/g,
  // Pattern: t(`key`)
  /\bt\s*\(\s*`(?<temp1>[^`]+)`/g,
  // Pattern: <Trans i18nKey="key" /> or <Trans i18nKey='key' />
  /i18nKey\s*=\s*["'](?<temp1>[^"']+)["']/g,
  // Pattern: <Trans i18nKey={"key"} /> or <Trans i18nKey={'key'} />
  /i18nKey\s*=\s*\{\s*["'](?<temp1>[^"']+)["']\s*\}/g,
];

// Extracts string literals from dynamic i18nKey={...} expressions (e.g. ternaries)
const I18N_KEY_BLOCK_PATTERN = /i18nKey\s*=\s*\{(?<block>[\s\S]*?)\}/g;
const STRING_LITERAL_PATTERN = /["'](?<key>[^"']+)["']/g;

/**
 * Remove `//` and `/* *\/` comments, so a translation call inside one is not counted as used.
 *
 * One left-to-right pass, linear in the input (regexes here backtracked polynomially, and read `//`
 * inside a string as a comment). It is a light tokenizer, not a parser:
 * - String, template and regex literals are skipped, so comment markers inside them survive:
 *   `<a href="//x">{t("k")}</a>` keeps its call. A template's `${…}` is scanned as code.
 * - A quote right after a letter or digit is JSX text (`Don't`), not a string. A `"` or `'` string also
 *   ends at the line end, so a stray quote cannot swallow the comments on later lines.
 * - A `/` starts a regex only where a value cannot precede it (after an operator, `(`, `,`, a keyword…);
 *   elsewhere it is division or a JSX closing tag.
 * - A `//` right after `:` is kept, so a bare URL in JSX text (`https://…`) stays.
 */
export function stripComments(content: string): string {
  const kept: string[] = [];
  let copiedUpTo = 0;
  const drop = (start: number, end: number): void => {
    kept.push(content.slice(copiedUpTo, start));
    copiedUpTo = end;
  };
  scanCode(content, 0, false, drop);
  kept.push(content.slice(copiedUpTo));
  return kept.join("");
}

const IDENTIFIER_CHAR = /[\w$]/;
// A `/` after one of these (or at the start) opens a regex; after anything else it divides.
const REGEX_PRECEDERS = new Set("(,=:[!&|?{};+-*%~^>".split(""));
const REGEX_PRECEDING_KEYWORDS = new Set([
  "return",
  "typeof",
  "instanceof",
  "in",
  "of",
  "new",
  "delete",
  "void",
  "throw",
  "case",
  "do",
  "else",
  "yield",
  "await",
]);

/**
 * Scan code from `start`, reporting each comment to `drop`. With `untilBrace`, stop after the `}` that
 * closes a template's `${` and return the index past it; otherwise run to the end.
 */
function scanCode(
  content: string,
  start: number,
  untilBrace: boolean,
  drop: (start: number, end: number) => void
): number {
  let depth = 0;
  let previous = -1; // index of the last significant (non-space, non-comment) character
  let i = start;

  while (i < content.length) {
    const commentEnd = findCommentEnd(content, i);
    if (commentEnd !== undefined) {
      drop(i, commentEnd);
      i = commentEnd;
      continue;
    }

    const char = content[i];
    if (char === "}" && untilBrace && depth === 0) return i + 1;
    if (char === "{") depth += 1;
    if (char === "}") depth -= 1;

    i = skipToken(content, i, previous, drop);
    if (!/\s/.test(char)) previous = i - 1;
  }
  return i;
}

/** The end of the comment starting at `i` (its line end for `//`), or `undefined` when none starts there. */
function findCommentEnd(content: string, i: number): number | undefined {
  if (content[i] !== "/") return undefined;
  if (content[i + 1] === "*") {
    const end = content.indexOf("*/", i + 2);
    return end === -1 ? content.length : end + 2;
  }
  if (content[i + 1] === "/" && content[i - 1] !== ":") {
    const end = content.indexOf("\n", i + 2);
    return end === -1 ? content.length : end;
  }
  return undefined;
}

/** The index past the token at `i`: a whole string, template or regex literal, else one character. */
function skipToken(
  content: string,
  i: number,
  previous: number,
  drop: (start: number, end: number) => void
): number {
  const char = content[i];
  if ((char === '"' || char === "'") && !IDENTIFIER_CHAR.test(content[i - 1] ?? "")) {
    return skipQuoted(content, i);
  }
  if (char === "`") return skipTemplate(content, i, drop);
  if (char === "/" && regexMayStart(content, previous)) return skipRegex(content, i);
  return i + 1;
}

/** Whether a `/` can open a regex here, judged by the significant character before it. */
function regexMayStart(content: string, previous: number): boolean {
  if (previous < 0) return true;
  const char = content[previous];
  if (REGEX_PRECEDERS.has(char)) return true;
  if (!IDENTIFIER_CHAR.test(char)) return false;
  let wordStart = previous;
  while (wordStart > 0 && IDENTIFIER_CHAR.test(content[wordStart - 1])) wordStart -= 1;
  return REGEX_PRECEDING_KEYWORDS.has(content.slice(wordStart, previous + 1));
}

/** The index just past the `"` or `'` string opening at `start`, or its line end if unterminated. */
function skipQuoted(content: string, start: number): number {
  const quote = content[start];
  let i = start + 1;
  while (i < content.length) {
    const char = content[i];
    if (char === "\\") i += 2;
    else if (char === quote) return i + 1;
    else if (char === "\n") return i;
    else i += 1;
  }
  return i;
}

/** The index just past the template literal opening at `start`; its `${…}` parts are scanned as code. */
function skipTemplate(content: string, start: number, drop: (start: number, end: number) => void): number {
  let i = start + 1;
  while (i < content.length) {
    const char = content[i];
    if (char === "\\") i += 2;
    else if (char === "`") return i + 1;
    else if (char === "$" && content[i + 1] === "{") i = scanCode(content, i + 2, true, drop);
    else i += 1;
  }
  return i;
}

/** The index just past the regex literal opening at `start` (its flags follow as plain text). */
function skipRegex(content: string, start: number): number {
  let inClass = false;
  let i = start + 1;
  while (i < content.length) {
    const char = content[i];
    if (char === "\\") i += 2;
    else if (char === "\n") return i;
    else if (inClass) {
      if (char === "]") inClass = false;
      i += 1;
    } else if (char === "[") {
      inClass = true;
      i += 1;
    } else if (char === "/") return i + 1;
    else i += 1;
  }
  return i;
}

/**
 * Extract translation keys from a file's content
 */
export function extractKeysFromContent(content: string): string[] {
  const keys: string[] = [];

  // Strip comments first to avoid detecting keys in comments
  const contentWithoutComments = stripComments(content);

  for (const pattern of TRANSLATION_PATTERNS) {
    let match: RegExpExecArray | null = null;
    // Reset lastIndex for global regex
    pattern.lastIndex = 0;

    while ((match = pattern.exec(contentWithoutComments)) !== null) {
      const key = match[1];
      // Skip dynamic keys (containing variables like ${}, {{}} etc.)
      if (!key.includes("${") && !key.includes("{{") && !key.includes("}")) {
        keys.push(key);
      }
    }
  }

  // Extract keys from dynamic i18nKey={...} expressions (e.g. ternaries, conditionals)
  I18N_KEY_BLOCK_PATTERN.lastIndex = 0;
  let blockMatch: RegExpExecArray | null = null;
  while ((blockMatch = I18N_KEY_BLOCK_PATTERN.exec(contentWithoutComments)) !== null) {
    const blockContent = blockMatch.groups?.block ?? "";
    STRING_LITERAL_PATTERN.lastIndex = 0;
    let strMatch: RegExpExecArray | null = null;
    while ((strMatch = STRING_LITERAL_PATTERN.exec(blockContent)) !== null) {
      const key = strMatch.groups?.key ?? "";
      if (key.includes(".") && !key.includes("${") && !key.includes(" ")) {
        keys.push(key);
      }
    }
  }

  return keys;
}
