import { describe, expect, test, vi } from "vitest";
import { extractKeysFromContent, stripComments } from "./extract-keys";

// Count the characters indexOf walks looking for the closing delimiter. Rescanning the rest of
// the input from each unclosed opener makes this count quadratic, regardless of runner speed.
function measureScan<T>(terminator: string, scan: () => T) {
  const nativeIndexOf = Object.getOwnPropertyDescriptor(String.prototype, "indexOf")?.value as (
    this: string,
    search: string,
    position?: number
  ) => number;
  let scanned = 0;
  const spy = vi.spyOn(String.prototype, "indexOf").mockImplementation(function (
    this: string,
    search: string,
    position?: number
  ) {
    const from = Math.min(Math.max(position ?? 0, 0), this.length);
    const found = nativeIndexOf.call(this, search, from);
    if (search === terminator) scanned += (found === -1 ? this.length : found) - from;
    return found;
  });
  try {
    const result = scan();
    return { result, scanned };
  } finally {
    spy.mockRestore();
  }
}

describe("stripComments", () => {
  test("removes single-line comments", () => {
    const content = `
      const test = t("valid.key");
      // t("comment.key")
      const another = t("another.key");
    `;
    const result = stripComments(content);
    expect(result).not.toContain('t("comment.key")');
    expect(result).toContain('t("valid.key")');
    expect(result).toContain('t("another.key")');
  });

  test("removes multi-line comments", () => {
    const content = `
      const test = t("valid.key");
      /* 
       * t("comment.key")
       * t("another.comment")
       */
      const another = t("another.key");
    `;
    const result = stripComments(content);
    expect(result).not.toContain('t("comment.key")');
    expect(result).not.toContain('t("another.comment")');
    expect(result).toContain('t("valid.key")');
    expect(result).toContain('t("another.key")');
  });

  test("removes inline multi-line comments", () => {
    const content = `const test = t("valid.key"); /* t("comment") */ const another = t("another.key");`;
    const result = stripComments(content);
    expect(result).not.toContain('t("comment")');
    expect(result).toContain('t("valid.key")');
    expect(result).toContain('t("another.key")');
  });

  test("handles mixed comments", () => {
    const content = `
      const test = t("valid.key");
      // Single line comment t("comment1")
      const another = t("another.key");
      /* Multi-line comment
       * t("comment2")
       */
      const third = t("third.key"); // t("comment3")
    `;
    const result = stripComments(content);
    expect(result).not.toContain('t("comment1")');
    expect(result).not.toContain('t("comment2")');
    expect(result).not.toContain('t("comment3")');
    expect(result).toContain('t("valid.key")');
    expect(result).toContain('t("another.key")');
    expect(result).toContain('t("third.key")');
  });

  test("preserves code without comments", () => {
    const content = `
      const test = t("valid.key");
      const another = t("another.key");
    `;
    const result = stripComments(content);
    expect(result).toContain('t("valid.key")');
    expect(result).toContain('t("another.key")');
  });

  test("handles empty content", () => {
    expect(stripComments("")).toBe("");
  });

  test("handles content with only comments", () => {
    const content = `
      // Comment only
      /* Another comment */
    `;
    const result = stripComments(content);
    expect(result.trim()).not.toContain("Comment only");
    expect(result.trim()).not.toContain("Another comment");
  });

  test("preserves URLs with // in them", () => {
    const content = `
      const link = "https://formbricks.com";
      const link2 = "http://example.com";
      const text = t("valid.key");
    `;
    const result = stripComments(content);
    expect(result).toContain("https://formbricks.com");
    expect(result).toContain("http://example.com");
    expect(result).toContain('t("valid.key")');
  });

  test("preserves translation keys on same line as URLs", () => {
    const content = `<Link href="https://formbricks.com">{t("s.create_your_own")}</Link>`;
    const result = stripComments(content);
    expect(result).toContain('t("s.create_your_own")');
    expect(result).toContain("https://formbricks.com");
  });

  test("removes actual comments but preserves URLs", () => {
    const content = `
      const url = "https://formbricks.com";
      // This is a real comment with t("comment.key")
      const text = t("valid.key");
      const api = "http://api.example.com"; // Comment after URL
    `;
    const result = stripComments(content);
    expect(result).toContain("https://formbricks.com");
    expect(result).toContain("http://api.example.com");
    expect(result).toContain('t("valid.key")');
    expect(result).not.toContain('t("comment.key")');
    expect(result).not.toContain("Comment after URL");
  });

  test("keeps a translation call after a protocol-relative URL in a string", () => {
    const content = `<a href="//example.com">{t("common.save")}</a>`;
    expect(stripComments(content)).toBe(content);
  });

  test("keeps comment markers inside strings and template literals", () => {
    const content = `const a = "/* not a comment */"; const b = '// nor this'; const c = \`// or \\\` this\`; t("k.k");`;
    expect(stripComments(content)).toBe(content);
  });

  test("still strips a comment after an escaped quote in a string", () => {
    const content = `const a = "say \\"hi\\""; // t("comment.key")\nt("valid.key");`;
    const result = stripComments(content);
    expect(result).not.toContain("comment.key");
    expect(result).toContain('t("valid.key")');
  });

  test("ends a quoted string at the line end, so a stray apostrophe cannot hide the next line's comment", () => {
    const content = `<p>Don't</p>\n// t("comment.key")\nt("valid.key");`;
    const result = stripComments(content);
    expect(result).not.toContain("comment.key");
    expect(result).toContain('t("valid.key")');
  });

  test("strips a comment after a regex literal holding a quote", () => {
    const content = `const re = /'/; // t("comment.key")\nconst cls = /["'/]/g; /* t("comment.two") */\nt("s.next");`;
    const result = stripComments(content);
    expect(result).not.toContain("comment.key");
    expect(result).not.toContain("comment.two");
    expect(result).toContain('t("s.next")');
  });

  test("reads a slash after a value as division, not a regex", () => {
    const content = `const half = total / 2; // t("comment.key")\nconst q = "a" / b; /* t("comment.two") */ t("s.next");`;
    const result = stripComments(content);
    expect(result).not.toContain("comment.key");
    expect(result).not.toContain("comment.two");
    expect(result).toContain('t("s.next")');
  });

  test("treats an apostrophe in JSX text as text", () => {
    const content = `<p>Don't{/* t("comment.key") */}</p>\n<p>It's {t("s.next")}</p> {/* t("comment.two") */}`;
    const result = stripComments(content);
    expect(result).not.toContain("comment.key");
    expect(result).not.toContain("comment.two");
    expect(result).toContain('t("s.next")');
  });

  test("strips comments inside template interpolations but not in template text", () => {
    const content = 'const x = `${/* t("comment.key") */ t("s.next")} // text ${{ a: `${b /* c */}` }.a}`;';
    expect(stripComments(content)).toBe('const x = `${ t("s.next")} // text ${{ a: `${b }` }.a}`;');
  });

  test("reads a quote right after a keyword as a string, not JSX text", () => {
    const content = `function label(t) { return'//'+t("common.save"); }\nconst k = typeof'x'; // t("comment.key")`;
    const result = stripComments(content);
    expect(result).toContain(`return'//'+t("common.save")`);
    expect(result).not.toContain("comment.key");
  });

  test("reads a slash between JSX expressions as text", () => {
    expect(extractKeysFromContent(`<p>{used}/{limit} {/* t("common.save") */}</p>`)).toEqual([]);
  });

  test("drops an unterminated block comment to the end", () => {
    expect(stripComments('t("valid.key"); /* t("comment.key")')).toBe('t("valid.key"); ');
  });

  test("scans an unterminated block comment in linear time", () => {
    const hostile = `/*${"a/*".repeat(2_000)}`;
    const { result, scanned } = measureScan("*/", () => stripComments(hostile));

    expect(result).toBe("");
    // The lower bound fails if a different scanner bypasses the counter entirely.
    expect(scanned).toBeGreaterThanOrEqual(hostile.length - "/*".length);
    expect(scanned).toBeLessThanOrEqual(hostile.length * 2);
  });
});

describe("extractKeysFromContent", () => {
  test("runs in linear time on unclosed i18nKey blocks", () => {
    const hostile = "i18nKey={{a".repeat(20_000);
    const { result, scanned } = measureScan("}", () => extractKeysFromContent(hostile));

    expect(result).toEqual([]);
    expect(scanned).toBeGreaterThanOrEqual(hostile.length - "i18nKey={".length);
    expect(scanned).toBeLessThanOrEqual(hostile.length * 2);
  });

  test('extracts keys from t("key") pattern with double quotes', () => {
    const content = `const text = t("auth.login");`;
    const keys = extractKeysFromContent(content);
    expect(keys).toContain("auth.login");
  });

  test("extracts keys from t('key') pattern with single quotes", () => {
    const content = `const text = t('auth.login');`;
    const keys = extractKeysFromContent(content);
    expect(keys).toContain("auth.login");
  });

  test("extracts keys from t(`key`) pattern with backticks", () => {
    const content = "const text = t(`auth.login`);";
    const keys = extractKeysFromContent(content);
    expect(keys).toContain("auth.login");
  });

  test('extracts keys from i18nKey="key" pattern', () => {
    const content = `<Trans i18nKey="auth.login" />`;
    const keys = extractKeysFromContent(content);
    expect(keys).toContain("auth.login");
  });

  test("extracts keys from i18nKey={'key'} pattern", () => {
    const content = `<Trans i18nKey={'auth.login'} />`;
    const keys = extractKeysFromContent(content);
    expect(keys).toContain("auth.login");
  });

  test('extracts keys from i18nKey={"key"} pattern', () => {
    const content = `<Trans i18nKey={"auth.login"} />`;
    const keys = extractKeysFromContent(content);
    expect(keys).toContain("auth.login");
  });

  test("extracts multiple keys from the same file", () => {
    const content = `
      const title = t("auth.login");
      const subtitle = t("auth.subtitle");
      <Trans i18nKey="auth.description" />
    `;
    const keys = extractKeysFromContent(content);
    expect(keys).toContain("auth.login");
    expect(keys).toContain("auth.subtitle");
    expect(keys).toContain("auth.description");
  });

  test("skips dynamic keys with ${}", () => {
    const content = "const text = t('auth.${type}.title`);";
    const keys = extractKeysFromContent(content);
    expect(keys).not.toContain("auth.${type}.title");
  });

  test("skips dynamic keys with {{}}", () => {
    const content = 'const text = t("auth.{{type}}.title");';
    const keys = extractKeysFromContent(content);
    expect(keys).not.toContain("auth.{{type}}.title");
  });

  test("skips keys with closing braces", () => {
    const content = 'const text = t("auth.}title");';
    const keys = extractKeysFromContent(content);
    expect(keys).not.toContain("auth.}title");
  });

  test("ignores keys in comments", () => {
    const content = `
      const text = t("valid.key");
      // t("comment.key")
      /* t("another.comment") */
    `;
    const keys = extractKeysFromContent(content);
    expect(keys).toContain("valid.key");
    expect(keys).not.toContain("comment.key");
    expect(keys).not.toContain("another.comment");
  });

  test("handles nested translation calls", () => {
    const content = `
      const message = condition ? t("key1") : t("key2");
    `;
    const keys = extractKeysFromContent(content);
    expect(keys).toContain("key1");
    expect(keys).toContain("key2");
  });

  test("extracts keys with dots in the path", () => {
    const content = `const text = t("auth.login.form.submit");`;
    const keys = extractKeysFromContent(content);
    expect(keys).toContain("auth.login.form.submit");
  });

  test("extracts keys with underscores", () => {
    const content = `const text = t("auth.login_form");`;
    const keys = extractKeysFromContent(content);
    expect(keys).toContain("auth.login_form");
  });

  test("extracts keys with hyphens", () => {
    const content = `const text = t("auth.login-form");`;
    const keys = extractKeysFromContent(content);
    expect(keys).toContain("auth.login-form");
  });

  test("extracts keys with numbers", () => {
    const content = `const text = t("auth.error404");`;
    const keys = extractKeysFromContent(content);
    expect(keys).toContain("auth.error404");
  });

  test("handles whitespace around function calls", () => {
    const content = `
      const text1 = t  (  "key1"  );
      const text2 = t( "key2" );
      const text3 = t("key3");
    `;
    const keys = extractKeysFromContent(content);
    expect(keys).toContain("key1");
    expect(keys).toContain("key2");
    expect(keys).toContain("key3");
  });

  test("returns empty array for content without translation keys", () => {
    const content = `
      const hello = "world";
      function test() { return "value"; }
    `;
    const keys = extractKeysFromContent(content);
    expect(keys).toEqual([]);
  });

  test("extracts keys with spaces (for later validation)", () => {
    const content = `const text = t("key with spaces");`;
    const keys = extractKeysFromContent(content);
    expect(keys).toContain("key with spaces");
  });

  test("extracts keys from lines containing URLs", () => {
    const content = `<Link href="https://formbricks.com">{t("s.create_your_own")}</Link>`;
    const keys = extractKeysFromContent(content);
    expect(keys).toContain("s.create_your_own");
    expect(keys).toHaveLength(1);
  });

  test("extracts keys from multiple lines with URLs and comments", () => {
    const content = `
      const url = "https://example.com";
      const text = t("valid.key");
      // This is a comment t("comment.key")
      <a href="http://test.com">{t("another.key")}</a>
    `;
    const keys = extractKeysFromContent(content);
    expect(keys).toContain("valid.key");
    expect(keys).toContain("another.key");
    expect(keys).not.toContain("comment.key");
    expect(keys).toHaveLength(2);
  });
});
