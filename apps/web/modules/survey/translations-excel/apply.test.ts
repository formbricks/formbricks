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
import { applyTranslationsPreview, createPreviewLanguages } from "./apply";

describe("createPreviewLanguages", () => {
  test("creates only the missing workspace languages, and reports a failed one", async () => {
    const preview = previewOf(
      readOf(
        [
          row("survey > elements[open] > headline", {
            en: { raw: "What should we improve?" },
            "ar-SA": { raw: "ما الذي يجب تحسينه؟" },
            "hi-IN": { raw: "हम क्या बेहतर करें?" },
          }),
        ],
        columns([{ code: "en", isDefault: true, canonical: "en-US" }, { code: "ar-SA" }, { code: "hi-IN" }])
      ),
      { canManageWorkspace: true }
    );
    const createWorkspaceLanguage = vi
      .fn()
      .mockImplementation((code: string) => Promise.resolve(languageOf(code)))
      .mockRejectedValueOnce(new Error("conflict"));

    const result = await createPreviewLanguages({ preview, createWorkspaceLanguage });

    expect(createWorkspaceLanguage).toHaveBeenCalledTimes(2);
    expect(result.created.size).toBe(1);
    expect(result.failedCodes.has("ar-SA")).toBe(true);
    expect(result.issues).toContainEqual(
      expect.objectContaining({
        code: "language_not_in_workspace",
        params: expect.objectContaining({ code: "ar-SA", reason: "create_failed" }),
      })
    );
  });
});

describe("applyTranslationsPreview", () => {
  test("adds a language the workspace has, with its translations", () => {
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

    const result = applyTranslationsPreview({
      localSurvey: SURVEY,
      preview,
      includeSource: false,
    });

    expect(result.survey.languages.map(({ language }) => language.code)).toEqual(["en", "de", "ar-SA"]);
    expect(result.applied.languagesAdded).toBe(1);
    expect(result.applied.translations).toBe(1);
    expect(headlineOf(result.survey)["ar-SA"]).toBe("ما الذي يجب تحسينه؟");
  });

  test("adds a first translation language to a survey that has only its default", () => {
    const survey = structuredClone(SURVEY);
    survey.languages = survey.languages.filter(({ default: isDefault }) => isDefault);
    const fr = languageOf("fr-FR");
    const preview = previewOf(
      readOf(
        [
          row("survey > elements[open] > headline", {
            en: { raw: "What should we improve?" },
            "fr-FR": { raw: "Que devons-nous améliorer ?" },
          }),
        ],
        columns([{ code: "en", isDefault: true, canonical: "en-US" }, { code: "fr-FR" }])
      ),
      { localSurvey: survey, persistedSurvey: survey, workspaceLanguages: [fr] }
    );

    expect(preview.languages.find(({ code }) => code === "fr-FR")?.status).toBe("add-to-survey");

    const result = applyTranslationsPreview({ localSurvey: survey, preview, includeSource: false });

    expect(result.survey.languages.map(({ language }) => language.code)).toEqual(["en", "fr-FR"]);
    expect(headlineOf(result.survey)["fr-FR"]).toBe("Que devons-nous améliorer ?");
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

    const createdLanguages = await createPreviewLanguages({ preview, createWorkspaceLanguage });
    const result = applyTranslationsPreview({
      localSurvey: SURVEY,
      preview,
      includeSource: false,
      createdLanguages,
    });

    expect(createWorkspaceLanguage).toHaveBeenCalledWith("ar-SA");
    expect(result.survey.languages.map(({ language }) => language.code)).toEqual(["en", "de", "ar-SA"]);
    expect(result.applied.languagesAdded).toBe(1);
    expect(result.applied.translations).toBe(1);
    expect(headlineOf(result.survey)["ar-SA"]).toBe("ما الذي يجب تحسينه؟");
  });

  test("writes a created language's cells under the code the workspace stores it by", async () => {
    // Another editor created the language first, spelled differently: the 409 path resolves to that copy.
    const existing = { ...languageOf("ar-SA"), code: "ar-sa" };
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

    const createdLanguages = await createPreviewLanguages({
      preview,
      createWorkspaceLanguage: vi.fn().mockResolvedValue(existing),
    });
    const result = applyTranslationsPreview({
      localSurvey: SURVEY,
      preview,
      includeSource: false,
      createdLanguages,
    });

    expect(result.survey.languages.map(({ language }) => language.code)).toEqual(["en", "de", "ar-sa"]);
    expect(headlineOf(result.survey)["ar-sa"]).toBe("ما الذي يجب تحسينه؟");
    expect(headlineOf(result.survey)).not.toHaveProperty("ar-SA");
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

    const createdLanguages = await createPreviewLanguages({ preview, createWorkspaceLanguage });
    const result = applyTranslationsPreview({
      localSurvey: SURVEY,
      preview,
      includeSource: false,
      createdLanguages,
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

  test("creates an unset Other placeholder with the editor's fallback, not the file's exporter text", () => {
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

    const result = applyTranslationsPreview({
      localSurvey: survey,
      preview,
      includeSource: false,
    });
    const appliedSingle = result.survey.blocks[0]?.elements.find(
      (element) => element.id === "single"
    ) as unknown as { otherOptionPlaceholder?: Record<string, string> };
    expect(appliedSingle.otherOptionPlaceholder).toEqual({
      default: "Please specify",
      "ar-SA": "يرجى التحديد",
    });
  });

  test("writes onto the survey the editor holds now, keeping a change the workbook does not touch", () => {
    const preview = previewOf(
      readOf([
        row("survey > elements[open] > headline", {
          en: { raw: "What should we improve?" },
          de: { raw: "Was sollen wir besser machen?" },
        }),
      ])
    );
    // The editor's survey moved since the preview was built: an element was added ahead of the one the
    // row names, so the preview's index path now points at another text.
    const moved = structuredClone(SURVEY);
    const block = moved.blocks[0];
    if (!block) throw new Error("fixture block missing");
    block.elements = [{ ...structuredClone(block.elements[0]), id: "inserted" }, ...block.elements];
    moved.name = "Renamed while the preview was open";

    const result = applyTranslationsPreview({ localSurvey: moved, preview, includeSource: false });
    const appliedOpen = result.survey.blocks[0]?.elements.find((element) => element.id === "open") as
      | { headline: Record<string, string> }
      | undefined;

    expect(result.applied.translations).toBe(1);
    expect(result.applied.skipped).toBe(0);
    expect(appliedOpen?.headline.de).toBe("Was sollen wir besser machen?");
    expect(result.survey.name).toBe("Renamed while the preview was open");
  });

  test("skips and counts a change whose text the survey no longer has", () => {
    const preview = previewOf(
      readOf([
        row("survey > elements[open] > headline", {
          en: { raw: "What should we improve?" },
          de: { raw: "Was sollen wir besser machen?" },
        }),
        row("survey > elements[gone] > headline", {
          en: { raw: "Gone" },
          de: { raw: "Weg" },
        }),
      ])
    );
    const shortened = structuredClone(SURVEY);
    const block = shortened.blocks[0];
    if (!block) throw new Error("fixture block missing");
    block.elements = block.elements.filter((element) => element.id !== "open");

    const result = applyTranslationsPreview({ localSurvey: shortened, preview, includeSource: false });

    expect(result.applied.translations).toBe(0);
    expect(result.applied.skipped).toBe(1);
  });
});
