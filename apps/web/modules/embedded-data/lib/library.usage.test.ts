import { fieldId, sharedRow, surveyId, visibleSurveyWhere, workspaceId } from "./__mocks__/library-setup";
import { describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { EMBEDDED_DATA_LIBRARY_MAX_FIELDS } from "../limits";
import { EmbeddedDataLibraryFullError } from "../types";
import {
  createSharedEmbeddedData,
  getSharedEmbeddedDataWithUsage,
  getSurveyEmbeddedField,
  promoteEmbeddedDataToShared,
} from "./library";

describe("getSharedEmbeddedDataWithUsage", () => {
  test("counts the surveys the reader can't see, not the visible ones a long list leaves out", async () => {
    const surveys = Array.from({ length: 28 }, (_, index) => ({
      id: `survey_${String(index)}`,
      name: `Survey ${String(index)}`,
      status: "inProgress",
    }));
    const unused = { ...sharedRow, id: "clff9999567890123456789012", key: "region" };
    vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([sharedRow, unused] as never);
    vi.mocked(prisma.survey.findMany).mockResolvedValue(surveys as never);
    // In another order than the surveys' names, which is the order they are named in.
    vi.mocked(prisma.surveyEmbeddedData.findMany).mockResolvedValue(
      surveys.map(({ id }) => ({ embeddedDataId: fieldId, surveyId: id })).reverse() as never
    );
    vi.mocked(prisma.surveyEmbeddedData.groupBy).mockResolvedValue([
      { embeddedDataId: fieldId, _count: { _all: 30 } },
    ] as never);

    const fields = await getSharedEmbeddedDataWithUsage(workspaceId, visibleSurveyWhere);

    expect(fields).toEqual([
      { ...sharedRow, surveyCount: 30, surveys: surveys.slice(0, 20), hiddenSurveyCount: 2 },
      { ...unused, surveyCount: 0, surveys: [], hiddenSurveyCount: 0 },
    ]);
  });
});

describe("getSurveyEmbeddedField", () => {
  test.each([
    ["no such survey", null, null],
    ["no field under the key", { workspaceId, embeddedDataLinks: [] }, { workspaceId, field: null }],
    [
      "the survey's own field",
      { workspaceId, embeddedDataLinks: [{ embeddedData: { id: fieldId, key: null } }] },
      { workspaceId, field: { id: fieldId, libraryKey: null } },
    ],
    [
      "a library field it links",
      { workspaceId, embeddedDataLinks: [{ embeddedData: { id: fieldId, key: "plan_tier" } }] },
      { workspaceId, field: { id: fieldId, libraryKey: "plan_tier" } },
    ],
  ])("%s", async (_label, stored, expected) => {
    vi.mocked(prisma.survey.findUnique).mockResolvedValue(stored as never);

    await expect(getSurveyEmbeddedField(surveyId, "plan")).resolves.toEqual(expected);
  });
});

describe("a full library", () => {
  test("refuses one more field, created or promoted", async () => {
    vi.mocked(prisma.embeddedData.count).mockResolvedValue(EMBEDDED_DATA_LIBRARY_MAX_FIELDS + 1);
    vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue({ ...sharedRow, key: null, surveyId });
    vi.mocked(prisma.embeddedData.create).mockResolvedValue({ ...sharedRow, key: "region" });
    vi.mocked(prisma.embeddedData.update).mockResolvedValue({ ...sharedRow, key: "region" });

    await expect(
      createSharedEmbeddedData(workspaceId, { key: "region", name: "Region", source: "ingested" })
    ).rejects.toThrow(EmbeddedDataLibraryFullError);
    await expect(promoteEmbeddedDataToShared(fieldId, workspaceId, { key: "region" })).rejects.toThrow(
      EmbeddedDataLibraryFullError
    );
  });
});
