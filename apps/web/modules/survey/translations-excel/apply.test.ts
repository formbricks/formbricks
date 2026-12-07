import { describe, expect, test, vi } from "vitest";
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

describe("applyTranslationsPreview", () => {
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
});
