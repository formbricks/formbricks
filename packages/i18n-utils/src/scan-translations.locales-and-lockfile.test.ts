import * as fs from "node:fs";
import * as path from "node:path";
import objectHash from "object-hash";
import { describe, expect, test, vi } from "vitest";
import { extractKeysFromContent } from "./extract-keys";
import {
  type LocaleTranslations,
  type ScanResults,
  type TranslationKeys,
  compareKeys,
  detectKeysWithSpaces,
  displayResults,
  flattenKeys,
  hasLockfileIssues,
  hasValidationIssues,
  loadAllLocaleTranslations,
  parseLockfile,
  validateLockfile,
} from "./scan-translations";

describe("Translation Scanner", () => {
  describe("compareKeys", () => {
    const localeOf = (values: Record<string, string>): LocaleTranslations => ({
      keys: new Set(Object.keys(values)),
      values,
    });

    test("reports missing, unused, spaced and placeholder-drifting keys together", () => {
      const results = compareKeys(
        new Set(["used.key", "missing.key", "key with space"]),
        new Set(["used.key", "unused.key", "drifted.key", "key with space"]),
        new Map([
          [
            "en-US",
            localeOf({
              "used.key": "Used",
              "unused.key": "Unused",
              "drifted.key": "Hello {name}",
              "key with space": "Spaced",
            }),
          ],
          ["de-DE", localeOf({ "used.key": "Benutzt", "drifted.key": "Hallo" })],
        ]),
        "en-US",
        "Test"
      );

      expect([...results.missingKeys]).toEqual(["missing.key"]);
      expect([...results.unusedKeys].sort()).toEqual(["drifted.key", "unused.key"]);
      expect([...results.keysWithSpaces]).toEqual(["key with space"]);
      expect([...results.incompleteTranslations.keys()]).toEqual(["de-DE"]);
      expect(results.placeholderMismatches.get("de-DE")).toEqual([
        {
          key: "drifted.key",
          expected: { icu: ["name"], i18next: [] },
          actual: { icu: [], i18next: [] },
        },
      ]);
    });
  });

  describe("displayResults", () => {
    const resultsWith = (overrides: Partial<ScanResults>): ScanResults => ({
      usedKeys: new Set(["a.b"]),
      translationKeys: new Set(["a.b"]),
      missingKeys: new Set(),
      unusedKeys: new Set(),
      incompleteTranslations: new Map(),
      placeholderMismatches: new Map(),
      keysWithSpaces: new Set(),
      lockfileValidation: { missing: [], outOfSync: [], extra: [] },
      ...overrides,
    });

    const loggedOutput = (results: ScanResults): string => {
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        displayResults(results, "Test", "en-US");
        return log.mock.calls.flat().join("\n");
      } finally {
        log.mockRestore();
      }
    };

    test("hasValidationIssues fails a package on placeholder drift alone", () => {
      expect(hasValidationIssues(resultsWith({}))).toBe(false);
      expect(
        hasValidationIssues(
          resultsWith({
            placeholderMismatches: new Map([
              ["de-DE", [{ key: "a.b", expected: { icu: ["x"], i18next: [] }, actual: null }]],
            ]),
          })
        )
      ).toBe(true);
    });

    test("hasLockfileIssues treats a lockfile that could not be validated as an issue", () => {
      expect(hasLockfileIssues(resultsWith({}))).toBe(false);
      expect(hasLockfileIssues(resultsWith({ lockfileValidation: null }))).toBe(true);
      expect(
        hasLockfileIssues(resultsWith({ lockfileValidation: { missing: [], outOfSync: ["a.b"], extra: [] } }))
      ).toBe(true);
    });

    test("announces matching placeholders when nothing is wrong", () => {
      expect(loggedOutput(resultsWith({}))).toContain("All locale placeholders match");
    });

    test("prints each mismatch with the expected and found placeholders", () => {
      const output = loggedOutput(
        resultsWith({
          placeholderMismatches: new Map([
            [
              "de-DE",
              [
                {
                  key: "a.b",
                  expected: { icu: ["minutes"], i18next: [] },
                  actual: { icu: [], i18next: ["minutes"] },
                },
                { key: "a.c", expected: { icu: ["x"], i18next: [] }, actual: null },
              ],
            ],
          ]),
        })
      );

      expect(output).toContain("PLACEHOLDER MISMATCHES");
      expect(output).toContain("en-US: {minutes}");
      expect(output).toContain("de-DE: {{minutes}}");
      expect(output).toContain("de-DE: (not valid ICU)");
    });

    test("lists each locale's missing keys, truncated after ten", () => {
      const output = loggedOutput(
        resultsWith({
          incompleteTranslations: new Map([
            ["de-DE", Array.from({ length: 12 }, (_, i) => `k.${i.toString()}`)],
          ]),
        })
      );

      expect(output).toContain("INCOMPLETE TRANSLATIONS");
      expect(output).toContain("📝 de-DE (12 missing keys):");
      expect(output).toContain("      • k.9");
      expect(output).not.toContain("      • k.10");
      expect(output).toContain("      ... and 2 more");
    });

    test("reports a missing lockfile", () => {
      const output = loggedOutput(resultsWith({ lockfileValidation: null }));

      expect(output).toContain("LOCKFILE MISSING");
      expect(output).not.toContain("LOCKFILE OUT OF SYNC");
    });

    test("reports each non-empty lockfile section and skips the empty ones", () => {
      const output = loggedOutput(
        resultsWith({
          lockfileValidation: {
            missing: Array.from({ length: 11 }, (_, i) => `m.${i.toString()}`),
            outOfSync: [],
            extra: ["e.0"],
          },
        })
      );

      expect(output).toContain("LOCKFILE OUT OF SYNC");
      expect(output).toContain("   • Keys missing from lockfile (11):");
      expect(output).toContain("      - m.9");
      expect(output).toContain("      ... and 1 more");
      expect(output).not.toContain("Keys out of sync/stale in lockfile");
      expect(output).toContain("   • Unused/extra keys in lockfile (1):");
      expect(output).toContain("      - e.0");
    });

    test("truncates long per-locale lists", () => {
      const mismatches = Array.from({ length: 11 }, (_, index) => ({
        key: `key.${index.toString().padStart(2, "0")}`,
        expected: { icu: ["x"], i18next: [] },
        actual: null,
      }));

      expect(
        loggedOutput(resultsWith({ placeholderMismatches: new Map([["de-DE", mismatches]]) }))
      ).toContain("... and 1 more");
    });
  });

  describe("loadAllLocaleTranslations", () => {
    const withTempLocales = async (
      files: Record<string, string>,
      run: (localesDir: string) => Promise<void>
    ): Promise<void> => {
      const tempBaseDir = fs.mkdtempSync(path.join(__dirname, "temp-test-i18n-load-"));
      const localesDir = path.join(tempBaseDir, "locales");
      fs.mkdirSync(localesDir);

      for (const [name, content] of Object.entries(files)) {
        fs.writeFileSync(path.join(localesDir, name), content);
      }

      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        await run(localesDir);
      } finally {
        log.mockRestore();
        fs.rmSync(tempBaseDir, { recursive: true, force: true });
      }
    };

    test("loads every locale's keys and messages", async () => {
      await withTempLocales(
        {
          "en-US.json": JSON.stringify({ auth: { login: "Login" } }),
          "de-DE.json": JSON.stringify({ auth: { login: "Anmeldung" } }),
        },
        async (localesDir) => {
          const translations = await loadAllLocaleTranslations(localesDir, "en-US", "Test");

          expect(translations.get("de-DE")).toEqual({
            keys: new Set(["auth.login"]),
            values: { "auth.login": "Anmeldung" },
          });
        }
      );
    });

    test("throws for a locale file that is not valid JSON", async () => {
      await withTempLocales(
        { "en-US.json": JSON.stringify({ a: "A" }), "de-DE.json": "{ not json" },
        async (localesDir) => {
          const error: unknown = await loadAllLocaleTranslations(localesDir, "en-US", "Test").catch(
            (caught: unknown) => caught
          );

          expect(error).toBeInstanceOf(Error);
          expect((error as Error).message).toContain("Failed to parse");
          expect((error as Error).cause).toBeInstanceOf(SyntaxError);
        }
      );
    });

    test("keeps the cause when the locales directory cannot be read", async () => {
      const missingDir = path.join(__dirname, "does-not-exist-locales");

      const error: unknown = await loadAllLocaleTranslations(missingDir, "en-US", "Test").catch(
        (caught: unknown) => caught
      );

      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain("Failed to read locales directory");
      expect((error as Error).cause).toHaveProperty("code", "ENOENT");
    });

    test("throws when the default locale is missing", async () => {
      await withTempLocales({ "de-DE.json": JSON.stringify({ a: "A" }) }, async (localesDir) => {
        await expect(loadAllLocaleTranslations(localesDir, "en-US", "Test")).rejects.toThrow(
          "Default locale en-US not found"
        );
      });
    });
  });

  describe("Integration tests", () => {
    test("complete workflow: extract, flatten, and validate keys", () => {
      // Simulated source code
      const sourceCode = `
        import { useTranslation } from 'react-i18next';
        
        export function LoginForm() {
          const { t } = useTranslation();
          
          return (
            <div>
              <h1>{t("auth.login.title")}</h1>
              <p>{t("auth.login.description")}</p>
              // This is a comment: t("should.be.ignored")
              <button>{t("auth.login.submit")}</button>
            </div>
          );
        }
      `;

      // Simulated translation file
      const translations: TranslationKeys = {
        auth: {
          login: {
            title: "Login",
            description: "Please log in to continue",
            submit: "Submit",
          },
        },
      };

      // Extract keys from source
      const usedKeys = extractKeysFromContent(sourceCode);
      expect(usedKeys).not.toContain("should.be.ignored");

      // Flatten translation keys
      const translationKeys = flattenKeys(translations);

      // Verify all used keys exist in translations
      for (const key of usedKeys) {
        expect(translationKeys).toContain(key);
      }

      // Check for spaces
      const usedKeysSet = new Set(usedKeys);
      const translationKeysSet = new Set(translationKeys);
      const keysWithSpaces = detectKeysWithSpaces(usedKeysSet, translationKeysSet);
      expect(keysWithSpaces.size).toBe(0);
    });

    test("detects missing keys", () => {
      const sourceCode = `
        const title = t("auth.login.title");
        const missing = t("auth.login.missing");
      `;

      const translations: TranslationKeys = {
        auth: {
          login: {
            title: "Login",
          },
        },
      };

      const usedKeys = extractKeysFromContent(sourceCode);
      const translationKeys = flattenKeys(translations);

      expect(usedKeys).toContain("auth.login.missing");
      expect(translationKeys).not.toContain("auth.login.missing");
    });

    test("detects unused keys", () => {
      const sourceCode = `
        const title = t("auth.login.title");
      `;

      const translations: TranslationKeys = {
        auth: {
          login: {
            title: "Login",
            unused: "This is not used",
          },
        },
      };

      const usedKeys = extractKeysFromContent(sourceCode);
      const translationKeys = flattenKeys(translations);

      expect(translationKeys).toContain("auth.login.unused");
      expect(usedKeys).not.toContain("auth.login.unused");
    });

    test("handles real-world complex scenario", () => {
      const sourceCode = `
        import { useTranslation } from 'react-i18next';
        import { Trans } from 'react-i18next';
        import Link from 'next/link';
        
        export function ComplexComponent() {
          const { t } = useTranslation();
          
          // Comment with t("ignored.key")
          const title = t("page.title");
          const subtitle = t('page.subtitle');
          const description = t(\`page.description\`);
          
          /* 
           * Multi-line comment
           * t("also.ignored")
           */
          
          return (
            <div>
              <h1>{title}</h1>
              <h2>{subtitle}</h2>
              <p>{description}</p>
              <Trans i18nKey="page.footer" />
              <Trans i18nKey={'page.header'} />
              <Trans i18nKey={"page.sidebar"} />
              <Link href="https://formbricks.com">{t("page.link")}</Link>
              {/* Inline comment t("inline.ignored") */}
            </div>
          );
        }
      `;

      const translations: TranslationKeys = {
        page: {
          title: "Title",
          subtitle: "Subtitle",
          description: "Description",
          footer: "Footer",
          header: "Header",
          sidebar: "Sidebar",
          link: "Create your own",
        },
      };

      const usedKeys = extractKeysFromContent(sourceCode);
      const translationKeys = flattenKeys(translations);

      // Verify valid keys are extracted
      expect(usedKeys).toContain("page.title");
      expect(usedKeys).toContain("page.subtitle");
      expect(usedKeys).toContain("page.description");
      expect(usedKeys).toContain("page.footer");
      expect(usedKeys).toContain("page.header");
      expect(usedKeys).toContain("page.sidebar");
      expect(usedKeys).toContain("page.link");

      // Verify commented keys are ignored
      expect(usedKeys).not.toContain("ignored.key");
      expect(usedKeys).not.toContain("also.ignored");
      expect(usedKeys).not.toContain("inline.ignored");

      // Verify no missing keys
      for (const key of usedKeys) {
        expect(translationKeys).toContain(key);
      }

      // Verify no keys with spaces
      const usedKeysSet = new Set(usedKeys);
      const translationKeysSet = new Set(translationKeys);
      const keysWithSpaces = detectKeysWithSpaces(usedKeysSet, translationKeysSet);
      expect(keysWithSpaces.size).toBe(0);
    });
  });

  describe("Lockfile Verification", () => {
    test("parseLockfile parses 4-space/32-hex line format", () => {
      const lockfileContent = `
# This is a comment
    auth.login: 20e1a4569e2b15c6d6b47b96e2b15c6d
    common.welcome: ea458b6dfc45f4486fbcfb895cf3bd38
    another_key: aaaaaabbbbbbccccccddddddeeeeee12
`;
      const result = parseLockfile(lockfileContent);
      expect(result).toEqual({
        "auth.login": "20e1a4569e2b15c6d6b47b96e2b15c6d",
        "common.welcome": "ea458b6dfc45f4486fbcfb895cf3bd38",
        another_key: "aaaaaabbbbbbccccccddddddeeeeee12",
      });
    });

    test("object-hash vs plain md5 check", () => {
      // In Lingo.dev / object-hash:
      // objectHash.MD5("Welcome to Formbricks") should match expected hash
      const val = "Welcome to Formbricks";
      const expectedHash = objectHash.MD5(val);
      // To prevent regressions where someone might change objectHash.MD5 to standard crypto MD5
      // crypto.createHash("md5").update("Welcome to Formbricks").digest("hex") would yield:
      // "7c7a10271701e0004944fb7f0f6797a1"
      // But objectHash.MD5 yields "7ce863429c5176739b8e0a1ea023f411"
      expect(expectedHash).toBe("7ce863429c5176739b8e0a1ea023f411");
      expect(expectedHash).not.toBe("7c7a10271701e0004944fb7f0f6797a1");
    });

    test("validateLockfile identifies missing, outOfSync, and extra keys", async () => {
      // Create a temporary directory structure
      const tempBaseDir = fs.mkdtempSync(path.join(__dirname, "temp-test-i18n-"));
      const localesDir = path.join(tempBaseDir, "locales");
      fs.mkdirSync(localesDir);

      // Write mock default locale JSON: default locale is en-US.json
      const localeData = {
        auth: {
          login: "Welcome to Formbricks", // outOfSync because hash will differ
          logout: "Sign out", // missing from lockfile
        },
        common: {
          welcome: "Hello", // in sync
        },
      };
      fs.writeFileSync(path.join(localesDir, "en-US.json"), JSON.stringify(localeData, null, 2));

      // Calculate correct hash for Hello
      const helloHash = objectHash.MD5("Hello");

      // Write mock i18n.lock
      const lockfileData = `
    common/welcome: ${helloHash}
    auth/login: 11111111111111111111111111111111
    common/extra_key: 320adebde930a8ae9253b8febf19e751
`;
      fs.writeFileSync(path.join(tempBaseDir, "i18n.lock"), lockfileData);

      try {
        const validation = await validateLockfile(localesDir, "en-US");
        expect(validation).toMatchObject({
          missing: ["auth/logout"],
          outOfSync: ["auth/login"],
          extra: ["common/extra_key"],
        });
      } finally {
        // Cleanup files
        fs.unlinkSync(path.join(localesDir, "en-US.json"));
        fs.unlinkSync(path.join(tempBaseDir, "i18n.lock"));
        fs.rmdirSync(localesDir);
        fs.rmdirSync(tempBaseDir);
      }
    });

    test("validateLockfile returns null when no lockfile exists", async () => {
      const tempBaseDir = fs.mkdtempSync(path.join(__dirname, "temp-test-i18n-no-lock-"));
      const localesDir = path.join(tempBaseDir, "locales");
      fs.mkdirSync(localesDir);

      try {
        const validation = await validateLockfile(localesDir, "en-US");
        expect(validation).toBeNull();
      } finally {
        fs.rmdirSync(localesDir);
        fs.rmdirSync(tempBaseDir);
      }
    });
  });
});
