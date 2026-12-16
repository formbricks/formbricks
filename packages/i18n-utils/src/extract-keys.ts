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
 * inside a string as a comment). It skips over string and template literals so that comment markers
 * inside them survive: `<a href="//x">{t("k")}</a>` keeps its call. A `"` or `'` string ends at the line
 * end too, so a stray apostrophe in JSX text cannot swallow the comments on later lines. A `//` right
 * after `:` is kept, so a bare URL in JSX text (`https://…`) stays as well.
 */
export function stripComments(content: string): string {
  let result = "";
  let copiedUpTo = 0;
  let i = 0;

  while (i < content.length) {
    const char = content[i];
    const next = content[i + 1];

    if (char === '"' || char === "'" || char === "`") {
      i = skipStringLiteral(content, i);
    } else if (char === "/" && next === "*") {
      const end = content.indexOf("*/", i + 2);
      result += content.slice(copiedUpTo, i);
      i = end === -1 ? content.length : end + 2;
      copiedUpTo = i;
    } else if (char === "/" && next === "/" && content[i - 1] !== ":") {
      const end = content.indexOf("\n", i + 2);
      result += content.slice(copiedUpTo, i);
      i = end === -1 ? content.length : end;
      copiedUpTo = i;
    } else {
      i += 1;
    }
  }

  return result + content.slice(copiedUpTo);
}

/** The index just past the string or template literal opening at `start`. */
function skipStringLiteral(content: string, start: number): number {
  const quote = content[start];
  let i = start + 1;
  while (i < content.length) {
    const char = content[i];
    if (char === "\\") {
      i += 2;
    } else if (char === quote) {
      return i + 1;
    } else if (char === "\n" && quote !== "`") {
      return i;
    } else {
      i += 1;
    }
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
