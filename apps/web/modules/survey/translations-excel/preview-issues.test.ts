import { describe, expect, test } from "vitest";
import { SURVEY, previewOf, readOf, row } from "./__fixtures__/translations-test-data";

describe("buildTranslationsPreview report notes", () => {
  test("reports a filled cell that cleaning left empty instead of dropping it", () => {
    const read = {
      ...readOf([
        row("survey > elements[open] > headline", {
          en: { raw: "What should we improve?" },
          de: { raw: "<svg/onload=alert(1)>", value: "" },
        }),
      ]),
      issues: [
        { code: "formatting_stripped" as const, severity: "warning" as const, row: 2, language: "de" },
      ],
    };

    const preview = previewOf(read);

    expect(preview.translationChanges).toEqual([]);
    expect(preview.issues).toContainEqual(
      expect.objectContaining({ code: "cell_emptied", row: 2, language: "de" })
    );
  });

  test("reports a rich-text cell that cleaning left as an empty paragraph", () => {
    const preview = previewOf(
      readOf([
        row("survey > elements[open] > headline", {
          en: { raw: "What should we improve?" },
          de: { raw: '<p><img src="logo.png"></p>', value: "<p></p>" },
        }),
      ])
    );

    expect(preview.translationChanges).toEqual([]);
    expect(preview.issues).toContainEqual(
      expect.objectContaining({ code: "cell_emptied", row: 2, language: "de" })
    );
  });

  test("lists a source cell's cleaning notes only while the source update is ticked", () => {
    const read = {
      ...readOf([
        row("survey > elements[open] > headline", {
          en: { raw: "<b>What</b> should we build?", value: "What should we build?" },
          de: { raw: "Was sollen wir verbessern?" },
        }),
      ]),
      issues: [
        { code: "formatting_stripped" as const, severity: "warning" as const, row: 2, language: "en" },
      ],
    };

    expect(previewOf(read).issues).not.toContainEqual(
      expect.objectContaining({ code: "formatting_stripped" })
    );
    expect(previewOf(read, { includeSource: true }).issues).toContainEqual(
      expect.objectContaining({ code: "formatting_stripped", row: 2 })
    );
  });

  test("notes a translation that drops a recall its source shows, and still applies it", () => {
    const survey = structuredClone(SURVEY);
    const consent = survey.blocks
      .flatMap((block) => block.elements)
      .find((element) => element.id === "consent") as unknown as {
      headline: Record<string, string>;
    };
    consent.headline.default = "Hi #recall:open/fallback:friend# from #recall:url/fallback:home#";
    const preview = previewOf(
      readOf([
        row("survey > elements[consent] > headline", {
          en: { raw: consent.headline.default },
          de: { raw: "Hallo" },
        }),
      ]),
      { localSurvey: survey }
    );

    expect(preview.translationChanges).toEqual([expect.objectContaining({ language: "de", next: "Hallo" })]);
    expect(preview.issues).toContainEqual(
      expect.objectContaining({
        code: "recall_dropped",
        severity: "info",
        row: 2,
        language: "de",
        params: { recalls: "@What should we improve?, @URL" },
      })
    );
  });

  test("does not note a translation that keeps every recall", () => {
    const survey = structuredClone(SURVEY);
    const consent = survey.blocks
      .flatMap((block) => block.elements)
      .find((element) => element.id === "consent") as unknown as {
      headline: Record<string, string>;
    };
    consent.headline.default = "Hi #recall:open/fallback:friend#";
    const preview = previewOf(
      readOf([
        row("survey > elements[consent] > headline", {
          en: { raw: consent.headline.default },
          de: { raw: "Hallo #recall:open/fallback:Freund#" },
        }),
      ]),
      { localSurvey: survey }
    );

    expect(preview.issues).not.toContainEqual(expect.objectContaining({ code: "recall_dropped" }));
  });

  test("drops the cleaning notes of a cell that changes nothing, and keeps those of an applied cell", () => {
    const read = {
      ...readOf([
        row("survey > elements[open] > headline", {
          en: { raw: "What should we improve?" },
          de: { raw: "Was sollen wir verbessern?" },
        }),
        row(
          "survey > elements[open] > placeholder",
          {
            en: { raw: "Type here" },
            de: { raw: "<b>Hier</b> schreiben", value: "&lt;b&gt;Hier&lt;/b&gt; schreiben" },
          },
          3
        ),
      ]),
      issues: [
        // The unchanged row's cell was cleaned too, but applies nothing: its note would mislead.
        { code: "formatting_stripped" as const, severity: "warning" as const, row: 2, language: "de" },
        { code: "markup_escaped" as const, severity: "warning" as const, row: 3, language: "de" },
      ],
    };

    const preview = previewOf(read);

    expect(preview.issues).toContainEqual(expect.objectContaining({ code: "markup_escaped", row: 3 }));
    expect(preview.issues).not.toContainEqual(
      expect.objectContaining({ code: "formatting_stripped", row: 2 })
    );
  });

  test("folds the Info sheet's default disagreement into the default-language message", () => {
    const survey = structuredClone(SURVEY);
    const defaultLanguage = survey.languages.find(({ default: isDefault }) => isDefault);
    if (!defaultLanguage) throw new Error("fixture default language missing");
    defaultLanguage.language.code = "fr-FR";
    const read = {
      ...readOf([
        row("survey > elements[open] > headline", { en: { raw: "Bienvenue" }, de: { raw: "Hallo" } }),
      ]),
      issues: [
        {
          code: "info_mismatch" as const,
          severity: "warning" as const,
          params: { field: "default", file: "en", info: "fr-FR" },
        },
        {
          code: "info_mismatch" as const,
          severity: "warning" as const,
          params: { field: "languages", file: "en, de", info: "it" },
        },
      ],
    };

    const preview = previewOf(read, { localSurvey: survey });

    expect(preview.issues).toContainEqual(expect.objectContaining({ code: "default_language_changed" }));
    expect(preview.issues).toContainEqual(
      expect.objectContaining({
        code: "info_mismatch",
        params: expect.objectContaining({ field: "languages" }),
      })
    );
    expect(preview.issues).not.toContainEqual(
      expect.objectContaining({
        code: "info_mismatch",
        params: expect.objectContaining({ field: "default" }),
      })
    );
  });

  test("keeps the Info sheet's default disagreement when the survey's default did not change", () => {
    const read = {
      ...readOf([row("survey > elements[open] > headline", { de: { raw: "Hallo" } })]),
      issues: [
        {
          code: "info_mismatch" as const,
          severity: "warning" as const,
          params: { field: "default", file: "en", info: "fr-FR" },
        },
      ],
    };

    expect(previewOf(read).issues).toContainEqual(
      expect.objectContaining({
        code: "info_mismatch",
        params: expect.objectContaining({ field: "default" }),
      })
    );
  });
});
