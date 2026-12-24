import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { resolveFormbricksMappingsInput } from "./mappings";

// Survey visibility (ENG-3282) is not enforced here: the readiness marker is off, not read from a database.
vi.mock("@/lib/authzed/scope-readiness", () => ({
  isSurveyVisibilityReady: vi.fn(() => Promise.resolve(false)),
}));
const outbound = vi.hoisted(() => ({ assertNewlyAttachedSurveysWorkspaceVisible: vi.fn() }));
vi.mock("@/lib/survey/visibility/outbound", () => outbound);

// Deliberately unmocked: @/lib/survey/utils — getElementsFromBlocks is a plain flatMap over the
// blocks, so the real one keeps the fixtures honest about the shape it reads.

const findSurveys = vi.mocked(prisma.survey.findMany, { partial: true, deep: true });

const WORKSPACE_ID = "clxxxxxxxxxxxxxxxx001";

const SURVEY_ID = "clxxxxxxxxxxxxxxxx003";
const OTHER_SURVEY_ID = "clxxxxxxxxxxxxxxxx004";

const buildSurvey = (id: string) => ({
  id,
  blocks: [
    {
      elements: [
        { id: "el-text", type: "openText" },
        { id: "el-nps", type: "nps" },
      ],
    },
    {
      elements: [
        { id: "el-rating", type: "rating" },
        // No Hub field type exists for file uploads.
        { id: "el-file", type: "fileUpload" },
      ],
    },
  ],
});

describe("resolveFormbricksMappingsInput", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    findSurveys.mockResolvedValue([buildSurvey(SURVEY_ID), buildSurvey(OTHER_SURVEY_ID)]);
  });

  test("resolves elements across surveys and blocks in the workspace", async () => {
    const result = await resolveFormbricksMappingsInput(
      [
        { surveyId: SURVEY_ID, elementIds: ["el-text", "el-rating"] },
        { surveyId: OTHER_SURVEY_ID, elementIds: ["el-nps"] },
      ],
      WORKSPACE_ID
    );

    expect(findSurveys).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        where: { workspaceId: WORKSPACE_ID, id: { in: [SURVEY_ID, OTHER_SURVEY_ID] } },
      })
    );
    expect(result).toEqual({
      type: "formbricks_survey",
      mappings: [
        { surveyId: SURVEY_ID, elementId: "el-text", hubFieldType: "text" },
        { surveyId: SURVEY_ID, elementId: "el-rating", hubFieldType: "rating" },
        { surveyId: OTHER_SURVEY_ID, elementId: "el-nps", hubFieldType: "nps" },
      ],
      surveyScopes: [
        { surveyId: SURVEY_ID, elementScope: "specific" },
        { surveyId: OTHER_SURVEY_ID, elementScope: "specific" },
      ],
      // Neither survey had its full supported set selected.
      elementScope: "specific",
    });
  });

  describe("form fields", () => {
    const form = { id: "form", type: "formFields", fields: [{ id: "company" }, { id: "seats" }] };
    const withElements = (elements: object[]) =>
      findSurveys.mockResolvedValue([{ id: SURVEY_ID, blocks: [{ elements }] }]);
    const resolve = (elementIds: string[]) =>
      resolveFormbricksMappingsInput([{ surveyId: SURVEY_ID, elementIds }], WORKSPACE_ID);

    test("a picked field maps as text under its form field path", async () => {
      withElements([{ id: "el-text", type: "openText" }, form]);
      expect(await resolve(["form.company"])).toMatchObject({
        mappings: [{ surveyId: SURVEY_ID, elementId: "form.company", hubFieldType: "text" }],
        elementScope: "specific",
      });
    });

    test("every other question picked is `all`, with or without the form fields", async () => {
      withElements([{ id: "el-text", type: "openText" }, form]);
      expect(await resolve(["el-text"])).toMatchObject({ elementScope: "all" });
      expect(await resolve(["el-text", "form.company"])).toMatchObject({ elementScope: "all" });
    });

    test("a survey with only form fields is `specific`, even with all of them picked", async () => {
      withElements([form]);
      expect(await resolve(["form.company", "form.seats"])).toMatchObject({ elementScope: "specific" });
    });

    test("a whole form cannot be mapped", async () => {
      withElements([form]);
      await expect(resolve(["form"])).rejects.toThrow(InvalidInputError);
    });
  });

  // The scope is what later tells reconciliation whether a question added to one of these surveys
  // should be mapped automatically. Deriving it here — the one moment the full candidate set is
  // known — is the whole reason it is stored rather than inferred at reconcile time.
  describe("elementScope derivation", () => {
    // buildSurvey exposes el-text (openText), el-nps (nps), el-rating (rating) and el-file
    // (fileUpload, unmappable). "Everything" therefore means the three mappable ones.
    const EVERY_SUPPORTED_ELEMENT = ["el-text", "el-nps", "el-rating"];

    test("is 'all' when every mappable element of every mapped survey is selected", async () => {
      const result = await resolveFormbricksMappingsInput(
        [
          { surveyId: SURVEY_ID, elementIds: EVERY_SUPPORTED_ELEMENT },
          { surveyId: OTHER_SURVEY_ID, elementIds: EVERY_SUPPORTED_ELEMENT },
        ],
        WORKSPACE_ID
      );

      expect(result).toMatchObject({ elementScope: "all" });
    });

    // The unmappable element can never be selected, so its absence must not make the source look
    // curated — otherwise no survey containing a file upload could ever track everything.
    test("is 'all' even though the survey holds an element with no Hub field", async () => {
      const result = await resolveFormbricksMappingsInput(
        [{ surveyId: SURVEY_ID, elementIds: [...EVERY_SUPPORTED_ELEMENT, "el-file"] }],
        WORKSPACE_ID
      );

      expect(result).toMatchObject({ elementScope: "all" });
    });

    test("is 'specific' when one element is left out", async () => {
      const result = await resolveFormbricksMappingsInput(
        [{ surveyId: SURVEY_ID, elementIds: ["el-text", "el-nps"] }],
        WORKSPACE_ID
      );

      expect(result).toMatchObject({ elementScope: "specific" });
    });

    test("tracks each survey independently across entries for the same survey", async () => {
      const result = await resolveFormbricksMappingsInput(
        [
          { surveyId: SURVEY_ID, elementIds: ["el-text"] },
          { surveyId: OTHER_SURVEY_ID, elementIds: ["el-text"] },
          { surveyId: SURVEY_ID, elementIds: ["el-rating", "el-nps"] },
        ],
        WORKSPACE_ID
      );

      expect(result).toMatchObject({
        elementScope: "specific",
        surveyScopes: [
          { surveyId: SURVEY_ID, elementScope: "all" },
          { surveyId: OTHER_SURVEY_ID, elementScope: "specific" },
        ],
      });
    });
  });

  test("answers not-found for a foreign survey before any visibility check can confirm it exists", async () => {
    findSurveys.mockResolvedValue([]);
    outbound.assertNewlyAttachedSurveysWorkspaceVisible.mockRejectedValueOnce(
      new Error("not workspace-visible")
    );

    await expect(
      resolveFormbricksMappingsInput([{ surveyId: SURVEY_ID, elementIds: ["el-text"] }], WORKSPACE_ID)
    ).rejects.toThrow(ResourceNotFoundError);
    expect(outbound.assertNewlyAttachedSurveysWorkspaceVisible).not.toHaveBeenCalled();
  });

  test("rejects the whole input when only one of several surveys is foreign", async () => {
    findSurveys.mockResolvedValue([{ id: SURVEY_ID, blocks: buildSurvey(SURVEY_ID).blocks }]);

    await expect(
      resolveFormbricksMappingsInput(
        [
          { surveyId: SURVEY_ID, elementIds: ["el-text"] },
          { surveyId: OTHER_SURVEY_ID, elementIds: ["el-text"] },
        ],
        WORKSPACE_ID
      )
    ).rejects.toThrow(ResourceNotFoundError);
  });

  test("rejects a survey that does not exist", async () => {
    findSurveys.mockResolvedValue([]);

    await expect(
      resolveFormbricksMappingsInput([{ surveyId: SURVEY_ID, elementIds: ["el-text"] }], WORKSPACE_ID)
    ).rejects.toThrow(ResourceNotFoundError);
  });

  test("skips unknown element ids and element types with no Hub field", async () => {
    const result = await resolveFormbricksMappingsInput(
      [{ surveyId: SURVEY_ID, elementIds: ["el-text", "el-gone", "el-file"] }],
      WORKSPACE_ID
    );

    expect(result.mappings).toEqual([{ surveyId: SURVEY_ID, elementId: "el-text", hubFieldType: "text" }]);
  });

  test("refuses a batch when one submitted survey has no supported selection", async () => {
    await expect(
      resolveFormbricksMappingsInput(
        [
          { surveyId: SURVEY_ID, elementIds: ["el-text"] },
          { surveyId: OTHER_SURVEY_ID, elementIds: ["el-gone"] },
        ],
        WORKSPACE_ID
      )
    ).rejects.toThrow(InvalidInputError);
  });

  test("throws InvalidInputError when nothing is mappable", async () => {
    await expect(
      resolveFormbricksMappingsInput([{ surveyId: SURVEY_ID, elementIds: ["el-file"] }], WORKSPACE_ID)
    ).rejects.toThrow(InvalidInputError);
  });
});
