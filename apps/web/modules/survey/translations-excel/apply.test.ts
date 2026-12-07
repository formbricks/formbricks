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
import { applyTranslationsPreview, buildTranslationsPreview } from "./apply";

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
  }: {
    localSurvey?: TSurvey;
    persistedSurvey?: TSurvey;
    workspaceLanguages?: Language[];
    canManageWorkspace?: boolean;
  } = {}
) =>
  buildTranslationsPreview({
    localSurvey,
    persistedSurvey,
    read,
    workspaceLanguages,
    canManageWorkspace,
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
        row("survey > elements[gone] > headline", {
          en: { raw: "Gone" },
          de: { raw: "Weg" },
        }),
      ])
    );

    expect(preview.translationChanges).toEqual([]);
    expect(preview.issues).toContainEqual(
      expect.objectContaining({
        code: "locator_skipped",
        params: expect.objectContaining({ reason: "unknown" }),
      })
    );
  });
});
