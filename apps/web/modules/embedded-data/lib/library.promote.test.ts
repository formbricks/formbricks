import { fieldId, sharedRow, surveyId, uniqueViolation, workspaceId } from "./__mocks__/library-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { EmbeddedDataKeyConflictError } from "../types";
import { promoteEmbeddedDataToShared } from "./library";

const localRow = { ...sharedRow, key: null, surveyId };

describe("promoteEmbeddedDataToShared", () => {
  test("sets the key and clears the owning survey in one update, touching nothing else", async () => {
    vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue(localRow);
    vi.mocked(prisma.embeddedData.update).mockResolvedValue(sharedRow);

    const field = await promoteEmbeddedDataToShared(fieldId, workspaceId, { key: "plan_tier" });

    expect(field).toEqual(sharedRow);
    // The survey's link and its storageKey live on SurveyEmbeddedData, which promote never writes.
    // `surveyId: { not: null }` in the predicate is what makes the write a compare-and-set against
    // the state the read checked, rather than a blind overwrite a second promote could race.
    expect(prisma.embeddedData.update).toHaveBeenCalledWith({
      where: { id: fieldId, workspaceId, surveyId: { not: null } },
      data: { key: "plan_tier", description: null, surveyId: null },
      select: expect.anything(),
    });
  });

  test("answers a row promoted out from under it the same way it answers a missing one", async () => {
    vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue(localRow);
    vi.mocked(prisma.embeddedData.update).mockRejectedValue(
      Object.assign(new Error("Record to update not found"), { code: PrismaErrorType.RecordNotFound })
    );

    await expect(promoteEmbeddedDataToShared(fieldId, workspaceId, { key: "plan_tier" })).rejects.toThrow(
      ResourceNotFoundError
    );
  });

  test("refuses a field that is already shared, or lives in another workspace", async () => {
    vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue(null);

    await expect(promoteEmbeddedDataToShared(fieldId, workspaceId, { key: "plan_tier" })).rejects.toThrow(
      ResourceNotFoundError
    );
    expect(prisma.embeddedData.update).not.toHaveBeenCalled();
  });

  test("refuses a reserved key before touching the row", async () => {
    vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue(localRow);

    await expect(promoteEmbeddedDataToShared(fieldId, workspaceId, { key: "lang" })).rejects.toThrow(
      "Key is reserved"
    );
    expect(prisma.embeddedData.update).not.toHaveBeenCalled();
  });

  describe("a computed field whose survey has another variable named `score`", () => {
    beforeEach(() => {
      vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue({
        ...localRow,
        source: "computed",
        dataType: "number",
      } as never);
      // Answers a clash only for a query that looks for `score` by key or by legacy name.
      vi.mocked(prisma.surveyEmbeddedData.findFirst).mockImplementation(((query: {
        where?: { embeddedData?: { OR?: Array<{ key?: string | null; name?: string }> } };
      }) => {
        const conditions = query.where?.embeddedData?.OR ?? [];
        const matches = conditions.some(
          (condition) => condition.key === "score" || (condition.key === null && condition.name === "score")
        );
        return Promise.resolve(matches ? { id: "cllk1234567890123456789012" } : null);
      }) as never);
    });

    test("refuses promoting it under that name", async () => {
      await expect(promoteEmbeddedDataToShared(fieldId, workspaceId, { key: "score" })).rejects.toThrow(
        InvalidInputError
      );
      expect(prisma.embeddedData.update).not.toHaveBeenCalled();
    });

    test("promotes it under any other name", async () => {
      vi.mocked(prisma.embeddedData.update).mockResolvedValue(sharedRow);

      await expect(promoteEmbeddedDataToShared(fieldId, workspaceId, { key: "plan_tier" })).resolves.toEqual(
        sharedRow
      );
      expect(prisma.embeddedData.update).toHaveBeenCalled();
    });
  });

  // v3 refuses a stored survey whose variable shares a name with a passed-in field, a question, a
  // block or an ending — case-insensitively — so promote must not create one.
  describe("a computed field whose survey uses `plan` and `satisfaction` elsewhere", () => {
    beforeEach(() => {
      vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue({
        ...localRow,
        source: "computed",
        dataType: "number",
      } as never);
      vi.mocked(prisma.surveyEmbeddedData.findFirst).mockResolvedValue(null);
      vi.mocked(prisma.surveyEmbeddedData.findMany).mockResolvedValue([{ storageKey: "Plan" }] as never);
      vi.mocked(prisma.survey.findFirst).mockResolvedValue({
        blocks: [{ id: "clbk1234567890123456789012", elements: [{ id: "satisfaction" }] }],
        endings: [{ id: "clnd1234567890123456789012" }],
      } as never);
    });

    test.each(["plan", "satisfaction", "clnd1234567890123456789012"])(
      "refuses promoting it under %s",
      async (key) => {
        await expect(promoteEmbeddedDataToShared(fieldId, workspaceId, { key })).rejects.toThrow(
          "Key matches a passed-in field, question, block or ending in this survey"
        );
        expect(prisma.embeddedData.update).not.toHaveBeenCalled();
      }
    );

    test("promotes it under a key nothing in the survey uses", async () => {
      vi.mocked(prisma.embeddedData.update).mockResolvedValue(sharedRow);

      await expect(promoteEmbeddedDataToShared(fieldId, workspaceId, { key: "score" })).resolves.toEqual(
        sharedRow
      );
    });
  });

  test("answers a taken key with the id of the row already holding it", async () => {
    const existingSharedId = "clee1234567890123456789012";
    vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue(localRow);
    vi.mocked(prisma.embeddedData.update).mockRejectedValue(uniqueViolation());
    vi.mocked(prisma.embeddedData.findUnique).mockResolvedValue({ id: existingSharedId } as never);

    const error = await promoteEmbeddedDataToShared(fieldId, workspaceId, { key: "plan_tier" }).catch(
      (e: unknown) => e
    );

    // The editor offers "use the library field instead", which needs the library row's id.
    expect(error).toBeInstanceOf(EmbeddedDataKeyConflictError);
    expect((error as EmbeddedDataKeyConflictError).existingId).toBe(existingSharedId);
  });
});
