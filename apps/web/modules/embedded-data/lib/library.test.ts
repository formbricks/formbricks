import {
  fieldId,
  resolveVisibleSurveyWhere,
  sharedRow,
  surveyId,
  uniqueViolation,
  visibleSurveyWhere,
  workspaceId,
} from "./__mocks__/library-setup";
import { describe, expect, test, vi } from "vitest";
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
  updateSharedEmbeddedData,
} from "./library";

const createInput: TCreateSharedEmbeddedDataInput = {
  key: "plan_tier",
  name: "Plan tier",
  source: "ingested",
};

const usageRow = { survey: { id: surveyId, name: "Onboarding", status: "inProgress" as const } };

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

  test("a field deleted during the edit is not found, and any other error passes through", async () => {
    const edit = () =>
      updateSharedEmbeddedData(fieldId, workspaceId, { name: "Tier" }, { resolveVisibleSurveyWhere });
    vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue(sharedRow);
    vi.mocked(prisma.embeddedData.update).mockRejectedValueOnce(
      Object.assign(new Error("Record to update not found"), { code: PrismaErrorType.RecordNotFound })
    );
    await expect(edit()).rejects.toThrow(ResourceNotFoundError);

    vi.mocked(prisma.embeddedData.update).mockRejectedValueOnce(new Error("connection lost"));
    await expect(edit()).rejects.toThrow("connection lost");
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

  test("a field someone else just deleted is not found, and any other error passes through", async () => {
    const remove = () => deleteSharedEmbeddedData(fieldId, workspaceId, resolveVisibleSurveyWhere);
    vi.mocked(prisma.embeddedData.findFirst).mockResolvedValue(sharedRow);
    vi.mocked(prisma.embeddedData.delete).mockRejectedValueOnce(
      Object.assign(new Error("Record to delete does not exist"), { code: PrismaErrorType.RecordNotFound })
    );
    await expect(remove()).rejects.toThrow(ResourceNotFoundError);

    vi.mocked(prisma.embeddedData.delete).mockRejectedValueOnce(new Error("connection lost"));
    await expect(remove()).rejects.toThrow("connection lost");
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
