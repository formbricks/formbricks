import { describe, expect, test } from "vitest";
import {
  type LocaleTranslations,
  type TranslationKeys,
  checkIncompleteTranslations,
  checkPlaceholderParity,
  detectKeysWithSpaces,
  extractPlaceholders,
  flattenKeys,
  flattenValues,
  forEachConcurrently,
} from "./scan-translations";

describe("forEachConcurrently", () => {
  test("runs every item once, never more than the limit at a time", async () => {
    const seen: number[] = [];
    let inFlight = 0;
    let peak = 0;
    await forEachConcurrently(
      Array.from({ length: 50 }, (_, i) => i),
      4,
      async (item) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 1));
        seen.push(item);
        inFlight -= 1;
      }
    );

    expect(seen.sort((a, b) => a - b)).toEqual(Array.from({ length: 50 }, (_, i) => i));
    expect(peak).toBe(4);
  });

  test.each([0, -1, 2.5, Number.NaN])("refuses a concurrency of %s", async (concurrency) => {
    await expect(forEachConcurrently([1, 2, 3], concurrency, () => Promise.resolve())).rejects.toThrow(
      "positive integer"
    );
  });

  test.each([1, 3])(
    "runs every remaining item after a task rejects, then rejects with each failure (concurrency %s)",
    async (concurrency) => {
      const seen: number[] = [];
      const run = forEachConcurrently([0, 1, 2, 3, 4, 5], concurrency, async (item) => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        seen.push(item);
        if (item === 1 || item === 4) throw new Error(`item ${item.toString()} failed`);
      });

      const failure = await run.then(
        () => null,
        (error: unknown) => error
      );
      expect(failure).toBeInstanceOf(AggregateError);
      expect((failure as AggregateError).errors.map((error: Error) => error.message).sort()).toEqual([
        "item 1 failed",
        "item 4 failed",
      ]);
      expect(seen.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5]);
    }
  );

  test("does nothing for no items", async () => {
    let calls = 0;
    await forEachConcurrently([], 8, () => {
      calls += 1;
      return Promise.resolve();
    });
    expect(calls).toBe(0);
  });
});

describe("Translation Scanner", () => {
  describe("flattenKeys", () => {
    test("flattens a simple nested object", () => {
      const input: TranslationKeys = {
        auth: {
          login: "Login",
          logout: "Logout",
        },
      };
      const result = flattenKeys(input);
      expect(result).toContain("auth.login");
      expect(result).toContain("auth.logout");
      expect(result).toHaveLength(2);
    });

    test("flattens a deeply nested object", () => {
      const input: TranslationKeys = {
        auth: {
          login: {
            form: {
              submit: "Submit",
              cancel: "Cancel",
            },
          },
        },
      };
      const result = flattenKeys(input);
      expect(result).toContain("auth.login.form.submit");
      expect(result).toContain("auth.login.form.cancel");
      expect(result).toHaveLength(2);
    });

    test("handles a flat object", () => {
      const input: TranslationKeys = {
        login: "Login",
        logout: "Logout",
        signup: "Sign Up",
      };
      const result = flattenKeys(input);
      expect(result).toContain("login");
      expect(result).toContain("logout");
      expect(result).toContain("signup");
      expect(result).toHaveLength(3);
    });

    test("handles mixed nesting levels", () => {
      const input: TranslationKeys = {
        auth: {
          login: "Login",
          form: {
            email: "Email",
          },
        },
        home: "Home",
      };
      const result = flattenKeys(input);
      expect(result).toContain("auth.login");
      expect(result).toContain("auth.form.email");
      expect(result).toContain("home");
      expect(result).toHaveLength(3);
    });

    test("handles empty object", () => {
      const input: TranslationKeys = {};
      const result = flattenKeys(input);
      expect(result).toEqual([]);
    });

    test("handles keys with special characters", () => {
      const input: TranslationKeys = {
        "auth-login": "Login",
        auth_logout: "Logout",
      };
      const result = flattenKeys(input);
      expect(result).toContain("auth-login");
      expect(result).toContain("auth_logout");
    });

    test("maintains key order", () => {
      const input: TranslationKeys = {
        a: "A",
        b: {
          c: "C",
          d: "D",
        },
        e: "E",
      };
      const result = flattenKeys(input);
      expect(result).toEqual(["a", "b.c", "b.d", "e"]);
    });

    test("handles numeric string values", () => {
      const input: TranslationKeys = {
        count: {
          one: "1 item",
          many: "{{count}} items",
        },
      };
      const result = flattenKeys(input);
      expect(result).toContain("count.one");
      expect(result).toContain("count.many");
    });

    test("handles keys with dots in their names", () => {
      const input: TranslationKeys = {
        "file.name": {
          label: "File Name",
        },
      };
      const result = flattenKeys(input);
      expect(result).toContain("file.name.label");
    });
  });

  describe("flattenValues", () => {
    test("maps dotted keys to their messages", () => {
      expect(flattenValues({ auth: { login: "Login", form: { email: "Email" } }, home: "Home" })).toEqual({
        "auth.login": "Login",
        "auth.form.email": "Email",
        home: "Home",
      });
    });

    test("skips leaves that are not messages", () => {
      const input = { count: 3, label: "Label" } as unknown as TranslationKeys;
      expect(flattenValues(input)).toEqual({ label: "Label" });
    });

    test("keeps a key named __proto__ as a plain entry", () => {
      const input = JSON.parse('{"__proto__": "Literal", "other": "Other"}') as TranslationKeys;
      const values = flattenValues(input);

      expect(Object.hasOwn(values, "__proto__")).toBe(true);
      expect(values.__proto__).toBe("Literal");
      expect(values.other).toBe("Other");
    });
  });

  describe("detectKeysWithSpaces", () => {
    test("detects keys with spaces in used keys", () => {
      const usedKeys = new Set(["valid.key", "key with space", "another.valid"]);
      const translationKeys = new Set(["valid.key", "another.valid"]);
      const result = detectKeysWithSpaces(usedKeys, translationKeys);
      expect(result).toContain("key with space");
      expect(result.size).toBe(1);
    });

    test("detects keys with spaces in translation keys", () => {
      const usedKeys = new Set(["valid.key"]);
      const translationKeys = new Set(["valid.key", "key with space"]);
      const result = detectKeysWithSpaces(usedKeys, translationKeys);
      expect(result).toContain("key with space");
      expect(result.size).toBe(1);
    });

    test("detects keys with tabs", () => {
      const usedKeys = new Set(["key\twith\ttab"]);
      const translationKeys = new Set([]);
      const result = detectKeysWithSpaces(usedKeys, translationKeys);
      expect(result).toContain("key\twith\ttab");
      expect(result.size).toBe(1);
    });

    test("detects keys with newlines", () => {
      const usedKeys = new Set(["key\nwith\nnewline"]);
      const translationKeys = new Set([]);
      const result = detectKeysWithSpaces(usedKeys, translationKeys);
      expect(result).toContain("key\nwith\nnewline");
      expect(result.size).toBe(1);
    });

    test("detects multiple keys with spaces", () => {
      const usedKeys = new Set(["key with space", "another space key"]);
      const translationKeys = new Set(["third space key"]);
      const result = detectKeysWithSpaces(usedKeys, translationKeys);
      expect(result).toContain("key with space");
      expect(result).toContain("another space key");
      expect(result).toContain("third space key");
      expect(result.size).toBe(3);
    });

    test("returns empty set when no keys have spaces", () => {
      const usedKeys = new Set(["valid.key", "another.valid.key", "third_key"]);
      const translationKeys = new Set(["valid.key", "another.valid.key"]);
      const result = detectKeysWithSpaces(usedKeys, translationKeys);
      expect(result.size).toBe(0);
    });

    test("deduplicates keys that appear in both sets", () => {
      const usedKeys = new Set(["key with space"]);
      const translationKeys = new Set(["key with space"]);
      const result = detectKeysWithSpaces(usedKeys, translationKeys);
      expect(result.size).toBe(1);
      expect(result).toContain("key with space");
    });

    test("handles empty sets", () => {
      const usedKeys = new Set<string>();
      const translationKeys = new Set<string>();
      const result = detectKeysWithSpaces(usedKeys, translationKeys);
      expect(result.size).toBe(0);
    });

    test("allows keys with underscores", () => {
      const usedKeys = new Set(["valid_key_with_underscores"]);
      const translationKeys = new Set([]);
      const result = detectKeysWithSpaces(usedKeys, translationKeys);
      expect(result.size).toBe(0);
    });

    test("allows keys with hyphens", () => {
      const usedKeys = new Set(["valid-key-with-hyphens"]);
      const translationKeys = new Set([]);
      const result = detectKeysWithSpaces(usedKeys, translationKeys);
      expect(result.size).toBe(0);
    });

    test("allows keys with dots", () => {
      const usedKeys = new Set(["valid.key.with.dots"]);
      const translationKeys = new Set([]);
      const result = detectKeysWithSpaces(usedKeys, translationKeys);
      expect(result.size).toBe(0);
    });

    test("detects mixed whitespace characters", () => {
      const usedKeys = new Set(["key with\ttab and\nnewline"]);
      const translationKeys = new Set([]);
      const result = detectKeysWithSpaces(usedKeys, translationKeys);
      expect(result).toContain("key with\ttab and\nnewline");
      expect(result.size).toBe(1);
    });
  });

  describe("extractPlaceholders", () => {
    test("collects a simple ICU argument", () => {
      expect(extractPlaceholders("Max file size limit is {maxSize} MB.")).toEqual({
        icu: ["maxSize"],
        i18next: [],
      });
    });

    test("collects the plural argument once, however often the branches repeat it", () => {
      expect(
        extractPlaceholders("{count, plural, one {{count} attribute} other {{count} attributes}}")
      ).toEqual({
        icu: ["count"],
        i18next: [],
      });
    });

    test("collects the select argument and the placeholders inside its branches", () => {
      expect(extractPlaceholders("{gender, select, other {{name} joined}}")).toEqual({
        icu: ["gender", "name"],
        i18next: [],
      });
    });

    test("keeps i18next-style placeholders separate from ICU ones", () => {
      expect(extractPlaceholders("Connected with {{workspace}} workspace")).toEqual({
        icu: [],
        i18next: ["workspace"],
      });
    });

    test("reports both syntaxes when a message mixes them", () => {
      expect(extractPlaceholders("{{current}} / {{limit}} {unit}")).toEqual({
        icu: ["unit"],
        i18next: ["current", "limit"],
      });
    });

    test("reads a branch that holds only an argument as ICU, not as {{name}}", () => {
      // `other {{count}}` is the `other` branch wrapping `{count}`: valid ICU the runtime formats.
      expect(extractPlaceholders("{count, plural, other {{count}}} 件")).toEqual({
        icu: ["count"],
        i18next: [],
      });
      expect(extractPlaceholders("{kind, select, a {{name}} other {x}}")).toEqual({
        icu: ["kind", "name"],
        i18next: [],
      });
    });

    test("ignores HTML, which the runtime hands to IntlMessageFormat as literal text", () => {
      expect(extractPlaceholders("Write <b>bold</b> {name}")).toEqual({ icu: ["name"], i18next: [] });
    });

    test("returns empty sets for a message without placeholders", () => {
      expect(extractPlaceholders("Just text, and a lone brace is fine: 100%")).toEqual({
        icu: [],
        i18next: [],
      });
    });

    test("collects number, date and time arguments", () => {
      expect(extractPlaceholders("{a, number} {b, date} {c, time}")).toEqual({
        icu: ["a", "b", "c"],
        i18next: [],
      });
    });

    test("treats ICU-escaped braces as literal text", () => {
      expect(extractPlaceholders("The '{'key'}' is written out")).toEqual({ icu: [], i18next: [] });
    });

    test("throws for a message the runtime cannot format", () => {
      expect(() => extractPlaceholders("{count, plural, one {# item} other {# items}")).toThrow(
        "EXPECT_ARGUMENT_CLOSING_BRACE"
      );
    });
  });

  describe("checkPlaceholderParity", () => {
    const asLocaleMap = (locales: Record<string, Record<string, string>>) => new Map(Object.entries(locales));

    test("reports nothing when the placeholders match", () => {
      const mismatches = checkPlaceholderParity(
        asLocaleMap({
          "en-US": { greeting: "Hey {name}", warning: "Including: {{surveys}}" },
          "de-DE": { greeting: "Hallo {name}", warning: "Einschließlich: {{surveys}}" },
        }),
        "en-US"
      );

      expect(mismatches.size).toBe(0);
    });

    test("reports a translation that dropped a placeholder", () => {
      const mismatches = checkPlaceholderParity(
        asLocaleMap({
          "en-US": { reset: "The link is valid for {minutes} minutes." },
          "pt-BR": { reset: "O link é válido por 24 horas." },
        }),
        "en-US"
      );

      expect(mismatches.get("pt-BR")).toEqual([
        { key: "reset", expected: { icu: ["minutes"], i18next: [] }, actual: { icu: [], i18next: [] } },
      ]);
    });

    test("reports a placeholder that changed syntax", () => {
      const mismatches = checkPlaceholderParity(
        asLocaleMap({
          "en-US": { warning: "Including: {surveys}" },
          "de-DE": { warning: "Einschließlich: {{surveys}}" },
        }),
        "en-US"
      );

      expect(mismatches.get("de-DE")).toEqual([
        {
          key: "warning",
          expected: { icu: ["surveys"], i18next: [] },
          actual: { icu: [], i18next: ["surveys"] },
        },
      ]);
    });

    test("accepts a translation that drops plural branches but keeps the argument", () => {
      // Languages without a plural form legitimately collapse `one`/`other` into one message.
      const mismatches = checkPlaceholderParity(
        asLocaleMap({
          "en-US": { options: "{count, plural, one {# option} other {# options}}" },
          "zh-Hans-CN": { options: "{count} 个选项" },
        }),
        "en-US"
      );

      expect(mismatches.size).toBe(0);
    });

    test("reports a placeholder nothing passes", () => {
      const mismatches = checkPlaceholderParity(
        asLocaleMap({
          "en-US": { title: "Hello" },
          "de-DE": { title: "Hallo {name}" },
        }),
        "en-US"
      );

      expect(mismatches.get("de-DE")).toEqual([
        { key: "title", expected: { icu: [], i18next: [] }, actual: { icu: ["name"], i18next: [] } },
      ]);
    });

    test("reports an unparseable translation instead of throwing", () => {
      const mismatches = checkPlaceholderParity(
        asLocaleMap({
          "en-US": { options: "{count, plural, one {# option} other {# options}}" },
          "sv-SE": { options: "{count, plural, one {# alternativ} other {# alternativ}" },
        }),
        "en-US"
      );

      expect(mismatches.get("sv-SE")).toEqual([
        { key: "options", expected: { icu: ["count"], i18next: [] }, actual: null },
      ]);
    });

    test("does not treat inherited Object keys as translated keys", () => {
      // `toString` exists on every object; without an own-property check this would be read as the
      // locale's translated message and reported as unparseable.
      const mismatches = checkPlaceholderParity(
        asLocaleMap({
          "en-US": { toString: "Hello {name}" },
          "de-DE": {},
        }),
        "en-US"
      );

      expect(mismatches.size).toBe(0);
    });

    test("ignores keys the locale does not have", () => {
      // A missing key is checkIncompleteTranslations' finding, not a placeholder mismatch.
      const mismatches = checkPlaceholderParity(
        asLocaleMap({
          "en-US": { present: "{x}", absent: "{y}" },
          "de-DE": { present: "{x}" },
        }),
        "en-US"
      );

      expect(mismatches.size).toBe(0);
    });

    test("throws when the default locale is absent", () => {
      expect(() => checkPlaceholderParity(asLocaleMap({ "de-DE": { a: "{x}" } }), "en-US")).toThrow(
        "Default locale en-US not found"
      );
    });

    test("fails when a default-locale message is not valid ICU", () => {
      // The runtime cannot format it either, so the scan must not silently skip it.
      expect(() =>
        checkPlaceholderParity(
          asLocaleMap({
            "en-US": { broken: "{count, plural" },
            "de-DE": { broken: "kaputt" },
          }),
          "en-US"
        )
      ).toThrow(/Default locale message "broken" is not valid ICU/);
    });
  });

  describe("checkIncompleteTranslations", () => {
    const localeOf = (values: Record<string, string>): LocaleTranslations => ({
      keys: new Set(Object.keys(values)),
      values,
    });

    test("lists the keys each locale is missing", () => {
      const incomplete = checkIncompleteTranslations(
        new Map([
          ["en-US", localeOf({ a: "", b: "" })],
          ["de-DE", localeOf({ a: "" })],
          ["fr-FR", localeOf({ a: "", b: "" })],
        ]),
        "en-US"
      );

      expect([...incomplete.entries()]).toEqual([["de-DE", ["b"]]]);
    });

    test("throws when the default locale is absent", () => {
      expect(() => checkIncompleteTranslations(new Map(), "en-US")).toThrow("Default locale en-US not found");
    });
  });
});
