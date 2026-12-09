import { describe, expect, test } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { EXCEL_EXPORT_MAX_CELL_CHARS } from "@/modules/survey/excel-export/limits";
import {
  SURVEY,
  TRUNCATED,
  columns,
  headlineOf,
  languageOf,
  previewOf,
  readOf,
  row,
} from "./__fixtures__/translations-test-data";
import { applyTranslationsPreview } from "./apply";
import { TranslationsPreviewError } from "./preview";

describe("buildTranslationsPreview", () => {
  test("treats an unchanged file as no changes", () => {
    const preview = previewOf(
      readOf([
        row("survey > elements[open] > headline", {
          en: { raw: "What should we improve?" },
          de: { raw: "Was sollen wir verbessern?" },
        }),
      ])
    );

    expect(preview.translationChanges).toEqual([]);
    expect(preview.sourceChanges).toEqual([]);
    expect(preview.hasChanges).toBe(false);
  });

  test("makes a changed translation a change and leaves an empty cell alone", () => {
    const preview = previewOf(
      readOf([
        row("survey > elements[open] > headline", {
          en: { raw: "What should we improve?" },
          de: { raw: "Was sollen wir besser machen?" },
        }),
        row("survey > elements[open] > placeholder", {
          en: { raw: "Type here" },
          de: { raw: "" },
        }),
      ])
    );

    expect(preview.translationChanges).toEqual([
      expect.objectContaining({
        textKey: "de",
        language: "de",
        current: "Was sollen wir verbessern?",
        next: "Was sollen wir besser machen?",
      }),
    ]);
    expect(preview.sourceChanges).toEqual([]);
  });

  test("keeps a source edit out of the applied changes until it is requested", () => {
    const read = readOf([
      row("survey > elements[open] > headline", {
        en: { raw: "What should we build?" },
        de: { raw: "Was sollen wir verbessern?" },
      }),
    ]);
    const preview = previewOf(read);

    expect(preview.sourceChanges).toHaveLength(1);
    expect(preview.translationChanges).toEqual([]);
    expect(preview.hasChanges).toBe(true);

    const withoutSource = applyTranslationsPreview({
      localSurvey: SURVEY,
      preview,
      includeSource: false,
    });
    expect(headlineOf(withoutSource.survey).default).toBe("What should we improve?");
    expect(withoutSource.applied.source).toBe(0);

    const withSource = applyTranslationsPreview({
      localSurvey: SURVEY,
      preview,
      includeSource: true,
    });
    expect(withSource.applied.source).toBe(1);
    expect(headlineOf(withSource.survey).default).toBe("What should we build?");
  });

  test("does not add a language for an all-empty column", () => {
    const preview = previewOf(
      readOf(
        [
          row("survey > elements[open] > headline", {
            en: { raw: "What should we improve?" },
            "ar-SA": { raw: "" },
          }),
        ],
        columns([{ code: "en", isDefault: true, canonical: "en-US" }, { code: "ar-SA" }])
      ),
      { workspaceLanguages: [languageOf("ar-SA")] }
    );

    expect(preview.languages.find(({ code }) => code === "ar-SA")?.status).toBe("empty");
    expect(preview.counts.languagesAdded).toBe(0);
    expect(preview.issues).toContainEqual(expect.objectContaining({ code: "language_empty" }));
  });

  test("skips a published option text and reports it", () => {
    const local = SURVEY;
    const persisted = { ...SURVEY, status: "inProgress" } as TSurvey;
    const preview = previewOf(
      readOf([
        row("survey > elements[single] > choices[no] > label", {
          en: { raw: "No" },
          de: { raw: "Nö" },
        }),
      ]),
      { localSurvey: local, persistedSurvey: persisted }
    );

    expect(preview.translationChanges).toEqual([]);
    expect(preview.issues).toContainEqual(
      expect.objectContaining({ code: "translation_locked", language: "de" })
    );
  });

  test("applies a published option text the editor unlocked before the upload", () => {
    const persisted = { ...SURVEY, status: "inProgress" } as TSurvey;
    const preview = previewOf(
      readOf([
        row("survey > elements[single] > choices[no] > label", {
          en: { raw: "No" },
          de: { raw: "Nö" },
        }),
      ]),
      {
        persistedSurvey: persisted,
        unlockedOptionTexts: [{ elementId: "single", list: "choices", optionId: "no", language: "de" }],
      }
    );

    expect(preview.translationChanges).toEqual([expect.objectContaining({ language: "de", next: "Nö" })]);
    expect(preview.issues).not.toContainEqual(expect.objectContaining({ code: "translation_locked" }));
  });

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

  test("skips a cell that adds a recall the source does not have", () => {
    const preview = previewOf(
      readOf([
        row("survey > elements[consent] > headline", {
          en: { raw: "Terms" },
          de: { raw: "#recall:not-in-source/fallback:friend#" },
        }),
      ])
    );

    expect(preview.translationChanges).toEqual([]);
    expect(preview.issues).toContainEqual(
      expect.objectContaining({ code: "recall_tokens_changed", language: "de" })
    );
  });

  test("skips a source cell the export had cut, while another language still applies", () => {
    const long = structuredClone(SURVEY);
    const open = long.blocks[0]?.elements[0] as unknown as { placeholder: Record<string, string> };
    open.placeholder.default = "x".repeat(40_000);
    const preview = previewOf(
      readOf([
        row("survey > elements[open] > placeholder", {
          en: { raw: "short" },
          de: { raw: "Kurz" },
        }),
      ]),
      { localSurvey: long }
    );

    expect(preview.sourceChanges).toEqual([]);
    expect(preview.issues).toContainEqual(
      expect.objectContaining({ code: "cell_truncated", language: "default" })
    );
    expect(preview.translationChanges).toContainEqual(
      expect.objectContaining({ language: "de", next: "Kurz" })
    );
  });

  test("applies a translation that keeps a workflow-variable recall token", () => {
    const survey = structuredClone(SURVEY);
    const consent = survey.blocks
      .flatMap((block) => block.elements)
      .find((element) => element.id === "consent") as unknown as {
      headline: Record<string, string>;
    };
    consent.headline.default = "Hi #recall:payload.email/fallback:friend#";
    const preview = previewOf(
      readOf([
        row("survey > elements[consent] > headline", {
          en: { raw: consent.headline.default },
          de: { raw: "Hallo #recall:payload.email/fallback:Freund#" },
        }),
      ]),
      { localSurvey: survey }
    );

    expect(preview.translationChanges).toEqual([
      expect.objectContaining({
        language: "de",
        next: "Hallo #recall:payload.email/fallback:Freund#",
      }),
    ]);
  });

  test("notes a translation that drops a recall its source shows, and still applies it", () => {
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
        params: { recalls: "@What should we improve?" },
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

  test("names each change's text and file column for the preview table", () => {
    const preview = previewOf(
      readOf([
        row("survey > elements[single] > choices[yes] > label", {
          en: { raw: "Yes" },
          de: { raw: "Jawohl" },
        }),
      ])
    );

    expect(preview.translationChanges).toEqual([
      expect.objectContaining({
        column: "de",
        text: {
          owner: expect.objectContaining({
            kind: "element",
            element: expect.objectContaining({ id: "single" }),
          }),
          field: expect.objectContaining({ kind: "choice", choiceId: "yes" }),
        },
      }),
    ]);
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

  test("blocks a language the workspace cannot create instead of promising it", () => {
    const read = readOf(
      [
        row("survey > elements[open] > headline", {
          en: { raw: "What should we improve?" },
          nso: { raw: "Kamogelo" },
        }),
      ],
      columns([
        { code: "en", isDefault: true, canonical: "en-US" },
        { code: "nso", canonical: "nso-ZA" },
      ])
    );

    for (const canManageWorkspace of [true, false]) {
      const preview = previewOf(read, { canManageWorkspace });
      expect(preview.languages.find(({ canonicalCode }) => canonicalCode === "nso-ZA")?.status).toBe(
        "blocked"
      );
      expect(preview.issues).toContainEqual(
        expect.objectContaining({
          code: "language_not_in_workspace",
          params: expect.objectContaining({ code: "nso-ZA", reason: "unsupported" }),
        })
      );
    }
  });

  test("warns when updating the source text would make two options identical", () => {
    const preview = previewOf(
      readOf([
        row("survey > elements[single] > choices[yes] > label", { en: { raw: "Yes" } }),
        row("survey > elements[single] > choices[no] > label", { en: { raw: "Yes" } }),
      ])
    );

    expect(preview.sourceChanges).toHaveLength(1);
    expect(preview.issues).toContainEqual(
      expect.objectContaining({
        code: "duplicate_labels",
        language: "default",
        params: expect.objectContaining({ elementId: "single", source: 1 }),
      })
    );
  });

  test("reports a duplicate option label before the user applies it", () => {
    const preview = previewOf(
      readOf(
        [
          row("survey > elements[single] > choices[yes] > label", {
            en: { raw: "Yes" },
            "ar-SA": { raw: "لا" },
          }),
          row("survey > elements[single] > choices[no] > label", {
            en: { raw: "No" },
            "ar-SA": { raw: "لا" },
          }),
        ],
        columns([{ code: "en", isDefault: true, canonical: "en-US" }, { code: "ar-SA" }])
      ),
      { workspaceLanguages: [languageOf("ar-SA")] }
    );

    expect(preview.issues).toContainEqual(
      expect.objectContaining({ code: "duplicate_labels", language: "ar-SA" })
    );
  });

  test("skips a row whose locator no longer exists", () => {
    const preview = previewOf(
      readOf([
        row("survey > elements[open] > headline", { de: { raw: "Hallo" } }),
        row("survey > elements[gone] > headline", {
          en: { raw: "Gone" },
          de: { raw: "Weg" },
        }),
      ])
    );

    expect(preview.translationChanges).toHaveLength(1);
    expect(preview.issues).toContainEqual(
      expect.objectContaining({
        code: "locator_skipped",
        params: expect.objectContaining({ reason: "unknown" }),
      })
    );
  });

  test("skips a row whose locator names more than one text", () => {
    const survey = structuredClone(SURVEY);
    const block = survey.blocks[0];
    const open = block?.elements.find((element) => element.id === "open");
    if (!block || !open) throw new Error("fixture element missing");
    block.elements.push(structuredClone(open));
    const preview = previewOf(
      readOf([
        row("survey > blocks[block-1] > buttonLabel", { de: { raw: "Hallo" } }),
        row("survey > elements[open] > headline", {
          en: { raw: "What should we improve?" },
          de: { raw: "Was sollten wir ändern?" },
        }),
      ]),
      { localSurvey: survey }
    );

    // A changed value on the ambiguous row: resolving it to the first match would produce a change.
    expect(preview.translationChanges).toEqual([
      expect.objectContaining({ locator: "survey > blocks[block-1] > buttonLabel" }),
    ]);
    expect(preview.issues).toContainEqual(
      expect.objectContaining({
        code: "locator_skipped",
        row: 2,
        params: expect.objectContaining({ reason: "duplicate" }),
      })
    );
  });

  test("does not treat the exported Other fallback as a source edit", () => {
    const locator = "survey > elements[single] > otherOptionPlaceholder";
    const previewWith = (stored: Record<string, string> | undefined, raw: string) => {
      const survey = structuredClone(SURVEY);
      const single = survey.blocks[0]?.elements.find((element) => element.id === "single") as unknown as {
        otherOptionPlaceholder?: Record<string, string>;
      };
      single.otherOptionPlaceholder = stored;
      return previewOf(readOf([row(locator, { en: { raw }, de: { raw: "Erzähl mehr" } })]), {
        localSurvey: survey,
        fallbackDefault: "Please specify",
      });
    };

    // An empty stored default and no stored value at all both export the editor's fallback.
    for (const stored of [{ default: "", de: "Erzähl mehr" }, undefined]) {
      expect(previewWith(stored, "Please specify").sourceChanges).toEqual([]);
      expect(previewWith(stored, "Bitte angeben").sourceChanges).toContainEqual(
        expect.objectContaining({ language: "default", next: "Bitte angeben" })
      );
    }
  });

  test("skips a cell the export cut even after the survey text was shortened", () => {
    const survey = structuredClone(SURVEY);
    const open = survey.blocks[0]?.elements.find((element) => element.id === "open") as unknown as {
      headline: Record<string, string>;
    };
    open.headline = { default: "What should we improve?", de: "Kurz" };
    const cut = `${"x".repeat(EXCEL_EXPORT_MAX_CELL_CHARS - TRUNCATED.length)}${TRUNCATED}`;
    const preview = previewOf(
      readOf([
        row("survey > elements[open] > headline", {
          en: { raw: "What should we improve?" },
          de: { raw: cut },
        }),
      ]),
      { localSurvey: survey }
    );

    expect(preview.translationChanges).toEqual([]);
    expect(preview.issues).toContainEqual(
      expect.objectContaining({ code: "cell_truncated", language: "de" })
    );
  });

  test("checks a translation's recalls against the source edit Apply will write", () => {
    const locator = "survey > elements[consent] > headline";
    const read = readOf([
      row(locator, {
        en: { raw: "Hi #recall:payload.email/fallback:friend#" },
        de: { raw: "Hallo #recall:payload.email/fallback:Freund#" },
      }),
    ]);

    // The stored source has no recall; only the approved source edit brings it.
    expect(previewOf(read, { includeSource: false }).translationChanges).toEqual([]);
    expect(previewOf(read, { includeSource: true }).translationChanges).toHaveLength(1);
  });

  test("skips a translation whose recall the approved source edit removes", () => {
    const survey = structuredClone(SURVEY);
    const consent = survey.blocks
      .flatMap((block) => block.elements)
      .find((element) => element.id === "consent") as unknown as { headline: Record<string, string> };
    consent.headline.default = "Hi #recall:payload.email/fallback:friend#";
    const read = readOf([
      row("survey > elements[consent] > headline", {
        en: { raw: "Terms" },
        de: { raw: "Hallo #recall:payload.email/fallback:Freund#" },
      }),
    ]);

    expect(previewOf(read, { localSurvey: survey, includeSource: false }).translationChanges).toHaveLength(1);
    const withSource = previewOf(read, { localSurvey: survey, includeSource: true });
    expect(withSource.translationChanges).toEqual([]);
    expect(withSource.issues).toContainEqual(
      expect.objectContaining({ code: "recall_tokens_changed", language: "de" })
    );
  });

  test("recognizes the exporter's Other fallback written in another locale", () => {
    const survey = structuredClone(SURVEY);
    const single = survey.blocks[0]?.elements.find((element) => element.id === "single") as unknown as {
      otherOptionPlaceholder?: Record<string, string>;
    };
    single.otherOptionPlaceholder = { default: "", de: "Erzähl mehr" };
    const read = {
      ...readOf([
        row("survey > elements[single] > otherOptionPlaceholder", {
          en: { raw: "Bitte angeben" },
          de: { raw: "Erzähl mehr" },
        }),
      ]),
      fallbackDefault: "Bitte angeben",
    };

    const preview = previewOf(read, { localSurvey: survey, fallbackDefault: "Please specify" });

    expect(preview.sourceChanges).toEqual([]);
  });

  test("keeps translations but skips source changes when the survey's default changed", () => {
    const survey = structuredClone(SURVEY);
    const defaultLanguage = survey.languages.find(({ default: isDefault }) => isDefault);
    if (!defaultLanguage) throw new Error("fixture default language missing");
    defaultLanguage.language.code = "fr-FR";
    const preview = previewOf(
      readOf([row("survey > elements[open] > headline", { en: { raw: "Bienvenue" }, de: { raw: "Hallo" } })]),
      { localSurvey: survey }
    );

    expect(preview.sourceChanges).toEqual([]);
    expect(preview.translationChanges).toHaveLength(1);
    expect(preview.issues).toContainEqual(expect.objectContaining({ code: "default_language_changed" }));
  });

  test("does not apply a column that is the survey's new default as a translation", () => {
    const survey = structuredClone(SURVEY);
    const defaultLanguage = survey.languages.find(({ default: isDefault }) => isDefault);
    const otherLanguage = survey.languages.find(({ default: isDefault }) => !isDefault);
    if (!defaultLanguage || !otherLanguage) throw new Error("fixture languages missing");
    // The survey's default moved from en to de-DE after the file was downloaded.
    defaultLanguage.language.code = "de-DE";
    otherLanguage.language.code = "en";
    const preview = previewOf(
      readOf([row("survey > elements[open] > headline", { en: { raw: "Bienvenue" }, de: { raw: "Hallo" } })]),
      { localSurvey: survey }
    );

    expect(preview.translationChanges).toEqual([]);
    // One message says the default changed; the column skip and the Info disagreement it implies are folded in.
    expect(preview.issues.map(({ code }) => code)).toEqual(["default_language_changed"]);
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

  test("does not report a language whose column matches by canonical code", () => {
    const survey = structuredClone(SURVEY);
    const german = survey.languages.find(({ default: isDefault }) => !isDefault);
    if (!german) throw new Error("fixture language missing");
    german.language.code = "de-DE";
    const preview = previewOf(readOf([row("survey > elements[open] > headline", { de: { raw: "Hallo" } })]), {
      localSurvey: survey,
    });

    expect(preview.languages.find(({ code }) => code === "de")?.status).toBe("existing");
    expect(preview.issues).not.toContainEqual(
      expect.objectContaining({ code: "removed_language", language: "de-DE" })
    );
  });

  test("refuses a workbook whose rows are all from another survey", () => {
    try {
      previewOf(
        readOf([row("survey > elements[gone] > headline", { en: { raw: "Gone" }, de: { raw: "Weg" } })])
      );
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(TranslationsPreviewError);
      expect((error as TranslationsPreviewError).reason).toBe("no_matching_rows");
    }
  });

  test("refuses a workbook whose only matching row is the shared welcome card", () => {
    // Every survey has a welcome card and its Locator holds no id, so a file from another survey always
    // matches that row; it proves nothing about which survey the file belongs to.
    try {
      previewOf(
        readOf([
          row("survey > welcomeCard > headline", { en: { raw: "Welcome" } }),
          row("survey > elements[gone] > headline", { en: { raw: "Gone" }, de: { raw: "Weg" } }),
        ])
      );
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(TranslationsPreviewError);
      expect((error as TranslationsPreviewError).reason).toBe("no_matching_rows");
    }
  });
});
