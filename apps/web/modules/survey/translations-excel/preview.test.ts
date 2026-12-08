import { describe, expect, test } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  SURVEY,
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
          de: { raw: "Was sollen wir verbessern?" },
        }),
      ]),
      { localSurvey: survey }
    );

    expect(preview.translationChanges).toHaveLength(1);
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
    expect(preview.issues).toContainEqual(
      expect.objectContaining({
        code: "language_skipped",
        params: expect.objectContaining({ reason: "survey_default" }),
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
