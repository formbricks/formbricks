import { describe, expect, test, vi } from "vitest";
import type { Language } from "@formbricks/database/prisma-browser";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { createIcuTranslate } from "@/modules/survey/excel-export/__fixtures__/translate";
import { EVERY_TEXT_SURVEY } from "@/modules/survey/lib/__fixtures__/every-text-survey";
import type {
  TTranslationsLanguageColumn,
  TTranslationsPreviewRead,
  TTranslationsSanitizedRow,
} from "@/modules/survey/translations-excel/types";
import { applyTranslationsPreview } from "./apply";
import { TranslationsPreviewError, buildTranslationsPreview } from "./preview";

const t = createIcuTranslate("en-US");
const SURVEY = EVERY_TEXT_SURVEY;
const TRUNCATED = t("workspace.surveys.export.excel.truncated");

const headlineOf = (survey: TSurvey): Record<string, string> => {
  const element = survey.blocks[0]?.elements[0];
  if (!element) throw new Error("fixture element missing");
  return (element as unknown as { headline: Record<string, string> }).headline;
};

const languageOf = (code: string): Language => ({
  id: `lang-${code}`,
  code,
  alias: null,
  workspaceId: SURVEY.workspaceId,
  createdAt: new Date(0),
  updatedAt: new Date(0),
});

const columns = (
  codes: { code: string; isDefault?: boolean; canonical?: string }[]
): TTranslationsLanguageColumn[] =>
  codes.map(({ code, isDefault = false, canonical = code }, index) => ({
    code,
    canonicalCode: canonical,
    header: isDefault ? `${code} — default` : code,
    column: index + 1,
    isDefault,
  }));

const row = (
  locator: string,
  cells: Record<string, { raw: string; value?: string }>,
  rowNumber = 2
): TTranslationsSanitizedRow => ({ row: rowNumber, locator, cells });

const readOf = (
  rows: TTranslationsSanitizedRow[],
  languages = columns([
    { code: "en", isDefault: true, canonical: "en-US" },
    { code: "de", canonical: "de-DE" },
  ])
): TTranslationsPreviewRead => ({
  languages,
  rows,
  info: null,
  issues: [],
  truncatedSuffix: TRUNCATED,
});

const previewOf = (
  read: TTranslationsPreviewRead,
  {
    localSurvey = SURVEY,
    persistedSurvey = SURVEY,
    workspaceLanguages = [] as Language[],
    canManageWorkspace = false,
    fallbackDefault = "Please specify",
  }: {
    localSurvey?: TSurvey;
    persistedSurvey?: TSurvey;
    workspaceLanguages?: Language[];
    canManageWorkspace?: boolean;
    fallbackDefault?: string;
  } = {}
) =>
  buildTranslationsPreview({
    localSurvey,
    persistedSurvey,
    read,
    workspaceLanguages,
    canManageWorkspace,
    fallbackDefault,
  });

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

  test("keeps a source edit out of the applied changes until it is requested", async () => {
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

    const withoutSource = await applyTranslationsPreview({
      localSurvey: SURVEY,
      preview,
      includeSource: false,
      createWorkspaceLanguage: vi.fn(),
    });
    expect(headlineOf(withoutSource.survey).default).toBe("What should we improve?");
    expect(withoutSource.applied.source).toBe(0);

    const withSource = await applyTranslationsPreview({
      localSurvey: SURVEY,
      preview,
      includeSource: true,
      createWorkspaceLanguage: vi.fn(),
    });
    expect(withSource.applied.source).toBe(1);
    expect(headlineOf(withSource.survey).default).toBe("What should we build?");
  });

  test("adds a language the workspace has, with its translations", async () => {
    const ar = languageOf("ar-SA");
    const preview = previewOf(
      readOf(
        [
          row("survey > elements[open] > headline", {
            en: { raw: "What should we improve?" },
            de: { raw: "Was sollen wir verbessern?" },
            "ar-SA": { raw: "ما الذي يجب تحسينه؟" },
          }),
        ],
        columns([
          { code: "en", isDefault: true, canonical: "en-US" },
          { code: "de", canonical: "de-DE" },
          { code: "ar-SA" },
        ])
      ),
      { workspaceLanguages: [ar] }
    );

    expect(preview.languages.find(({ code }) => code === "ar-SA")?.status).toBe("add-to-survey");
    expect(preview.counts.languagesAdded).toBe(1);
    expect(preview.counts.languagesCreated).toBe(0);

    const result = await applyTranslationsPreview({
      localSurvey: SURVEY,
      preview,
      includeSource: false,
      createWorkspaceLanguage: vi.fn(),
    });

    expect(result.survey.languages.map(({ language }) => language.code)).toEqual(["en", "de", "ar-SA"]);
    expect(result.applied.languagesAdded).toBe(1);
    expect(result.applied.translations).toBe(1);
    expect(headlineOf(result.survey)["ar-SA"]).toBe("ما الذي يجب تحسينه؟");
  });

  test("creates a missing workspace language at Apply when the user may manage the workspace", async () => {
    const created = languageOf("ar-SA");
    const createWorkspaceLanguage = vi.fn().mockResolvedValue(created);
    const preview = previewOf(
      readOf(
        [
          row("survey > elements[open] > headline", {
            en: { raw: "What should we improve?" },
            "ar-SA": { raw: "ما الذي يجب تحسينه؟" },
          }),
        ],
        columns([{ code: "en", isDefault: true, canonical: "en-US" }, { code: "ar-SA" }])
      ),
      { canManageWorkspace: true }
    );

    expect(preview.languages.find(({ code }) => code === "ar-SA")?.status).toBe("create-in-workspace");
    expect(preview.counts.languagesCreated).toBe(1);

    const result = await applyTranslationsPreview({
      localSurvey: SURVEY,
      preview,
      includeSource: false,
      createWorkspaceLanguage,
    });

    expect(createWorkspaceLanguage).toHaveBeenCalledWith("ar-SA");
    expect(result.survey.languages.map(({ language }) => language.code)).toEqual(["en", "de", "ar-SA"]);
    expect(result.applied.languagesAdded).toBe(1);
  });

  test("reports a workspace language that could not be created and skips its cells", async () => {
    const createWorkspaceLanguage = vi.fn().mockRejectedValue(new Error("conflict"));
    const preview = previewOf(
      readOf(
        [
          row("survey > elements[open] > headline", {
            en: { raw: "What should we improve?" },
            "ar-SA": { raw: "ما الذي يجب تحسينه؟" },
          }),
        ],
        columns([{ code: "en", isDefault: true, canonical: "en-US" }, { code: "ar-SA" }])
      ),
      { canManageWorkspace: true }
    );

    const result = await applyTranslationsPreview({
      localSurvey: SURVEY,
      preview,
      includeSource: false,
      createWorkspaceLanguage,
    });

    expect(result.survey.languages.map(({ language }) => language.code)).toEqual(["en", "de"]);
    expect(result.applied.translations).toBe(0);
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: "language_not_in_workspace",
        params: expect.objectContaining({ code: "ar-SA", reason: "create_failed" }),
      })
    );
  });

  test("skips a missing workspace language when the user may not manage the workspace", () => {
    const preview = previewOf(
      readOf(
        [
          row("survey > elements[open] > headline", {
            en: { raw: "What should we improve?" },
            "ar-SA": { raw: "ما الذي يجب تحسينه؟" },
          }),
        ],
        columns([{ code: "en", isDefault: true, canonical: "en-US" }, { code: "ar-SA" }])
      ),
      { canManageWorkspace: false }
    );

    expect(preview.languages.find(({ code }) => code === "ar-SA")?.status).toBe("blocked");
    expect(preview.translationChanges).toEqual([]);
    expect(preview.issues).toContainEqual(
      expect.objectContaining({ code: "language_not_in_workspace", language: "ar-SA" })
    );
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

  test("creates an unset Other placeholder with the editor's fallback, not the file's exporter text", async () => {
    const survey = structuredClone(SURVEY);
    const single = survey.blocks[0]?.elements.find((element) => element.id === "single") as unknown as {
      otherOptionPlaceholder?: Record<string, string>;
    };
    single.otherOptionPlaceholder = undefined;
    const preview = previewOf(
      readOf(
        [
          row("survey > elements[single] > otherOptionPlaceholder", {
            en: { raw: "Veuillez préciser" },
            "ar-SA": { raw: "يرجى التحديد" },
          }),
        ],
        columns([{ code: "en", isDefault: true, canonical: "en-US" }, { code: "ar-SA" }])
      ),
      { localSurvey: survey, workspaceLanguages: [languageOf("ar-SA")], fallbackDefault: "Please specify" }
    );

    const change = preview.translationChanges.find(({ language }) => language === "ar-SA");
    expect(change?.defaultValue).toBe("Please specify");

    const result = await applyTranslationsPreview({
      localSurvey: survey,
      preview,
      includeSource: false,
      createWorkspaceLanguage: vi.fn(),
    });
    const appliedSingle = result.survey.blocks[0]?.elements.find(
      (element) => element.id === "single"
    ) as unknown as { otherOptionPlaceholder?: Record<string, string> };
    expect(appliedSingle.otherOptionPlaceholder).toEqual({
      default: "Please specify",
      "ar-SA": "يرجى التحديد",
    });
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
        row("survey > welcomeCard > headline", {
          en: { raw: "Welcome" },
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
        row("survey > welcomeCard > headline", { de: { raw: "Hallo" } }),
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

  test("keeps translations but skips source changes when the survey's default changed", () => {
    const survey = structuredClone(SURVEY);
    const defaultLanguage = survey.languages.find(({ default: isDefault }) => isDefault);
    if (!defaultLanguage) throw new Error("fixture default language missing");
    defaultLanguage.language.code = "fr-FR";
    const preview = previewOf(
      readOf([row("survey > welcomeCard > headline", { en: { raw: "Bienvenue" }, de: { raw: "Hallo" } })]),
      { localSurvey: survey }
    );

    expect(preview.sourceChanges).toEqual([]);
    expect(preview.translationChanges).toHaveLength(1);
    expect(preview.issues).toContainEqual(expect.objectContaining({ code: "default_language_changed" }));
  });

  test("does not report a language whose column matches by canonical code", () => {
    const survey = structuredClone(SURVEY);
    const german = survey.languages.find(({ default: isDefault }) => !isDefault);
    if (!german) throw new Error("fixture language missing");
    german.language.code = "de-DE";
    const preview = previewOf(readOf([row("survey > welcomeCard > headline", { de: { raw: "Hallo" } })]), {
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
});
