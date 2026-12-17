import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import {
  EmbeddedDataInUseError,
  EmbeddedDataKeyConflictError,
  type TCreateSharedEmbeddedDataInput,
} from "../types";
import {
  createSharedEmbeddedData,
  deleteSharedEmbeddedData,
  getEmbeddedDataUsage,
  getEmbeddedDataWorkspaceId,
  getSharedEmbeddedData,
  promoteEmbeddedDataToShared,
  updateSharedEmbeddedData,
} from "./library";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/database", () => ({
  prisma: {
    embeddedData: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    surveyEmbeddedData: { findMany: vi.fn(), findFirst: vi.fn(), count: vi.fn() },
    survey: { findFirst: vi.fn() },
    response: { findFirst: vi.fn() },
  },
}));
vi.mock("react", () => ({ cache: <T>(fn: T) => fn }));

const workspaceId = "clww1234567890123456789012";
const fieldId = "clff1234567890123456789012";
const surveyId = "clss1234567890123456789012";

/** A stored shared row, as the select returns it. */
const sharedRow = {
  id: fieldId,
  createdAt: new Date("2026-04-21T10:00:00.000Z"),
  updatedAt: new Date("2026-04-21T10:00:00.000Z"),
  key: "plan_tier",
  name: "Plan tier",
  description: null,
  source: "ingested" as const,
  dataType: "string" as const,
  defaultValue: null,
  locked: false,
  surveyId: null,
  workspaceId,
};

const localRow = { ...sharedRow, key: null, surveyId };

const createInput: TCreateSharedEmbeddedDataInput = {
  key: "plan_tier",
  name: "Plan tier",
  source: "ingested",
};

const usageRow = { survey: { id: surveyId, name: "Onboarding", status: "inProgress" as const } };

/** A reader's survey-visibility clause, as `getUserVisibleSurveyWhere` builds it for a plain member. */
const visibleSurveyWhere = {
  OR: [{ visibility: "workspace" as const }, { ownerId: "cluu1234567890123456789012" }],
};
/** Resolved lazily: only the refusals that name surveys ask for it. */
const resolveVisibleSurveyWhere = vi.fn(async () => visibleSurveyWhere);

const uniqueViolation = () =>
  Object.assign(new Error("Unique constraint failed"), {
    code: PrismaErrorType.UniqueConstraintViolation,
  });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(prisma.surveyEmbeddedData.findMany).mockResolvedValue([]);
  vi.mocked(prisma.surveyEmbeddedData.count).mockResolvedValue(0);
  resolveVisibleSurveyWhere.mockImplementation(async () => visibleSurveyWhere);
});

describe("getSharedEmbeddedData", () => {
  test("lists only rows with a library key, and reports how many surveys link each", async () => {
    vi.mocked(prisma.embeddedData.findMany).mockResolvedValue([
      { ...sharedRow, _count: { surveyLinks: 3 } },
    ] as never);

    const fields = await getSharedEmbeddedData(workspaceId);

    expect(fields).toEqual([{ ...sharedRow, surveyCount: 3 }]);
    // `key: { not: null }` is the whole definition of shared, so a local row must never reach the list.
    expect(prisma.embeddedData.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workspaceId, key: { not: null } } })
    );
  });
});

describe("getEmbeddedDataWorkspaceId", () => {
  test("answers for a local row too, since promote starts from one", async () => {
    vi.mocked(prisma.embeddedData.findUnique).mockResolvedValue({ workspaceId } as never);

    await expect(getEmbeddedDataWorkspaceId(fieldId)).resolves.toBe(workspaceId);
    // Unscoped on purpose: this lookup is what establishes the scope everything else is checked against.
    expect(prisma.embeddedData.findUnique).toHaveBeenCalledWith({
      where: { id: fieldId },
      select: { workspaceId: true },
    });
  });

  test("answers null when no row has the id", async () => {
    vi.mocked(prisma.embeddedData.findUnique).mockResolvedValue(null);

    await expect(getEmbeddedDataWorkspaceId(fieldId)).resolves.toBeNull();
  });
});

describe("createSharedEmbeddedData", () => {
  test("stores a field with no owning survey", async () => {
    vi.mocked(prisma.embeddedData.create).mockResolvedValue(sharedRow);

    const field = await createSharedEmbeddedData(workspaceId, createInput);

    expect(field).toEqual(sharedRow);
    expect(prisma.embeddedData.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ surveyId: null, key: "plan_tier" }) })
    );
  });

  test("refuses a key outside the safe-identifier charset, with the schema's own message", async () => {
    await expect(createSharedEmbeddedData(workspaceId, { ...createInput, key: "Plan-Tier" })).rejects.toThrow(
      "Key must start with a lowercase letter and contain only a-z, 0-9 and _"
    );
    expect(prisma.embeddedData.create).not.toHaveBeenCalled();
  });

  test("refuses a reserved key, which ingestion would never fill", async () => {
    await expect(createSharedEmbeddedData(workspaceId, { ...createInput, key: "lang" })).rejects.toThrow(
      "Key is reserved"
    );
    expect(prisma.embeddedData.create).not.toHaveBeenCalled();
  });

  test("refuses a default value that disagrees with the declared data type", async () => {
    await expect(
      createSharedEmbeddedData(workspaceId, { ...createInput, dataType: "number", defaultValue: "seven" })
    ).rejects.toThrow("A number field's default value must be a number");
  });

  test("refuses locking anything but an ingested field", async () => {
    await expect(
      createSharedEmbeddedData(workspaceId, { ...createInput, source: "computed", locked: true })
    ).rejects.toThrow("Only ingested fields can be locked");
  });

  test("refuses a reserved source, which is a code catalog rather than a row", async () => {
    await expect(
      createSharedEmbeddedData(workspaceId, { ...createInput, source: "reserved" })
    ).rejects.toThrow("Reserved fields are a code catalog and are never stored as rows");
  });

  test("maps the unique violation on [workspaceId, key] to a key conflict", async () => {
    vi.mocked(prisma.embeddedData.create).mockRejectedValue(uniqueViolation());

    const error = await createSharedEmbeddedData(workspaceId, createInput).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(EmbeddedDataKeyConflictError);
    expect(error).toBeInstanceOf(InvalidInputError);
    // A plain create has no "use the existing one instead" offer to make, so it carries no id.
    expect((error as EmbeddedDataKeyConflictError).existingId).toBeNull();
  });

  test("rethrows a prisma error that is not the key conflict", async () => {
    vi.mocked(prisma.embeddedData.create).mockRejectedValue(
      Object.assign(new Error("boom"), { code: "P2003" })
    );

    await expect(createSharedEmbeddedData(workspaceId, createInput)).rejects.toThrow("boom");
  });
});

describe("updateSharedEmbeddedData", () => {
  test("writes the editable columns", async () => {
    vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue(sharedRow);
    vi.mocked(prisma.embeddedData.update).mockResolvedValue({ ...sharedRow, name: "Tier" });

    const field = await updateSharedEmbeddedData(
      fieldId,
      workspaceId,
      { name: "Tier" },
      { resolveVisibleSurveyWhere }
    );

    expect(field.name).toBe("Tier");
    expect(prisma.embeddedData.update).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: fieldId, workspaceId } })
    );
  });

  test("keeps a stored key that has since become reserved, so the field stays editable", async () => {
    const legacyRow = { ...sharedRow, key: "latitude" };
    vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue(legacyRow);
    vi.mocked(prisma.embeddedData.update).mockResolvedValue({ ...legacyRow, name: "Lat" });

    const field = await updateSharedEmbeddedData(
      fieldId,
      workspaceId,
      { name: "Lat" },
      { resolveVisibleSurveyWhere }
    );

    expect(field.name).toBe("Lat");
  });

  test("a row with no library key is not found here", async () => {
    vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue(null);

    await expect(
      updateSharedEmbeddedData(fieldId, workspaceId, { name: "Tier" }, { resolveVisibleSurveyWhere })
    ).rejects.toThrow(ResourceNotFoundError);
    expect(prisma.embeddedData.update).not.toHaveBeenCalled();
  });

  test("re-checks the merged row, so a patch cannot reach a state a create would refuse", async () => {
    vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue(sharedRow);

    // The stored field is a string; the patch retypes it to number and leaves a string default behind.
    await expect(
      updateSharedEmbeddedData(
        fieldId,
        workspaceId,
        { dataType: "number", defaultValue: "seven" },
        { resolveVisibleSurveyWhere }
      )
    ).rejects.toThrow("A number field's default value must be a number");
    expect(prisma.embeddedData.update).not.toHaveBeenCalled();
  });

  test("refuses a data-type change once a linked survey has a response, naming the surveys", async () => {
    vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue(sharedRow);
    vi.mocked(prisma.surveyEmbeddedData.findMany)
      .mockResolvedValueOnce([{ surveyId }] as never)
      .mockResolvedValueOnce([usageRow] as never);
    vi.mocked(prisma.surveyEmbeddedData.count).mockResolvedValue(1);
    vi.mocked(prisma.response.findFirst).mockResolvedValue({ id: "clrr1234567890123456789012" } as never);

    const error = await updateSharedEmbeddedData(
      fieldId,
      workspaceId,
      { dataType: "number" },
      { resolveVisibleSurveyWhere }
    ).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(EmbeddedDataInUseError);
    expect((error as EmbeddedDataInUseError).usage).toEqual({
      surveys: [usageRow.survey],
      hiddenSurveyCount: 0,
    });
    // The surveys it names are only the ones the caller can see (ENG-6811).
    expect(prisma.surveyEmbeddedData.findMany).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { embeddedDataId: fieldId, workspaceId, survey: visibleSurveyWhere } })
    );
    expect(prisma.embeddedData.update).not.toHaveBeenCalled();
  });

  test("allows the same data-type change once the caller has acknowledged the responses", async () => {
    vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue(sharedRow);
    vi.mocked(prisma.embeddedData.update).mockResolvedValue({ ...sharedRow, dataType: "number" } as never);

    const field = await updateSharedEmbeddedData(
      fieldId,
      workspaceId,
      { dataType: "number" },
      { resolveVisibleSurveyWhere, acknowledgeExistingResponses: true }
    );

    expect(field.dataType).toBe("number");
    // The acknowledgement is what skips the guard, so nothing should have been counted.
    expect(prisma.response.findFirst).not.toHaveBeenCalled();
  });

  test("allows a data-type change while no linked survey holds a response", async () => {
    vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue(sharedRow);
    vi.mocked(prisma.surveyEmbeddedData.findMany).mockResolvedValue([{ surveyId }] as never);
    vi.mocked(prisma.response.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.embeddedData.update).mockResolvedValue({ ...sharedRow, dataType: "number" } as never);

    await expect(
      updateSharedEmbeddedData(fieldId, workspaceId, { dataType: "number" }, { resolveVisibleSurveyWhere })
    ).resolves.toMatchObject({ dataType: "number" });
  });

  test("does not run the response guard when the patch re-declares the current data type", async () => {
    vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue(sharedRow);
    vi.mocked(prisma.embeddedData.update).mockResolvedValue(sharedRow);

    await updateSharedEmbeddedData(
      fieldId,
      workspaceId,
      { dataType: "string", name: "Tier" },
      { resolveVisibleSurveyWhere }
    );

    // Re-sending the same type is not a change, so a field with responses stays renameable.
    expect(prisma.response.findFirst).not.toHaveBeenCalled();
    // Nor does it resolve the caller's survey visibility: only a refusal names surveys.
    expect(resolveVisibleSurveyWhere).not.toHaveBeenCalled();
  });
});

describe("deleteSharedEmbeddedData", () => {
  test("removes a field nothing links", async () => {
    vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue(sharedRow);

    const field = await deleteSharedEmbeddedData(fieldId, workspaceId, resolveVisibleSurveyWhere);

    expect(field).toEqual(sharedRow);
    expect(prisma.embeddedData.delete).toHaveBeenCalledWith({ where: { id: fieldId, workspaceId } });
    // An unused field costs one count: nothing to name, so no visibility lookup.
    expect(prisma.surveyEmbeddedData.findMany).not.toHaveBeenCalled();
    expect(resolveVisibleSurveyWhere).not.toHaveBeenCalled();
  });

  test("refuses while a survey links it, and says which", async () => {
    vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue(sharedRow);
    vi.mocked(prisma.surveyEmbeddedData.findMany).mockResolvedValue([usageRow] as never);
    vi.mocked(prisma.surveyEmbeddedData.count).mockResolvedValue(1);

    const error = await deleteSharedEmbeddedData(fieldId, workspaceId, resolveVisibleSurveyWhere).catch(
      (e: unknown) => e
    );

    // The cascade on SurveyEmbeddedData would otherwise strip the field from every linked survey.
    expect(error).toBeInstanceOf(EmbeddedDataInUseError);
    expect((error as EmbeddedDataInUseError).usage).toEqual({
      surveys: [usageRow.survey],
      hiddenSurveyCount: 0,
    });
    expect(prisma.embeddedData.delete).not.toHaveBeenCalled();
  });

  test("refuses while only surveys hidden from the caller link it, without naming them", async () => {
    vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue(sharedRow);
    vi.mocked(prisma.surveyEmbeddedData.findMany).mockResolvedValue([]);
    vi.mocked(prisma.surveyEmbeddedData.count).mockResolvedValue(2);

    const error = await deleteSharedEmbeddedData(fieldId, workspaceId, resolveVisibleSurveyWhere).catch(
      (e: unknown) => e
    );

    expect(error).toBeInstanceOf(EmbeddedDataInUseError);
    expect((error as EmbeddedDataInUseError).usage).toEqual({ surveys: [], hiddenSurveyCount: 2 });
    expect(prisma.embeddedData.delete).not.toHaveBeenCalled();
  });
});

// ENG-6811: the usage list named every linked survey, Restricted ones included.
describe("getEmbeddedDataUsage", () => {
  test("names only the surveys the reader can see and counts the rest", async () => {
    vi.mocked(prisma.surveyEmbeddedData.findMany).mockResolvedValue([usageRow] as never);
    vi.mocked(prisma.surveyEmbeddedData.count).mockResolvedValue(3);

    await expect(getEmbeddedDataUsage(fieldId, workspaceId, visibleSurveyWhere)).resolves.toEqual({
      surveys: [usageRow.survey],
      hiddenSurveyCount: 2,
    });
    expect(prisma.surveyEmbeddedData.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { embeddedDataId: fieldId, workspaceId, survey: visibleSurveyWhere } })
    );
    expect(prisma.surveyEmbeddedData.count).toHaveBeenCalledWith({
      where: { embeddedDataId: fieldId, workspaceId },
    });
  });
});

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
