import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma, type PrismaClientKnownRequestError } from "@formbricks/database/prisma";
import { DatabaseError, InvalidInputError } from "@formbricks/types/errors";
import { createFeedbackSourceWithMappings } from "./service";
import {
  ENV_ID,
  FEEDBACK_SOURCE_ID,
  FRD_ID,
  SURVEY_ID,
  mockFeedbackSource,
  mockFeedbackSourceWithMappings,
  mockFeedbackSourceWithMappingsFromDb,
} from "./service-test-fixtures";

vi.mock("@formbricks/database", () => ({ prisma: { $transaction: vi.fn() } }));

vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(),
}));

vi.mock("@formbricks/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

// Mirrors the real P2003 `meta` produced by Prisma 7 with the @prisma/adapter-pg driver: the
// constraint name is nested under driverAdapterError.cause, NOT at the top level. Tests must use
// this shape so the FK-mapping logic is exercised against what the DB layer actually emits.
const makeForeignKeyError = (constraintName: string): PrismaClientKnownRequestError =>
  new Prisma.PrismaClientKnownRequestError("Foreign key constraint violated", {
    code: "P2003",
    clientVersion: "7.8.0",
    meta: {
      modelName: "FeedbackSource",
      driverAdapterError: {
        name: "DriverAdapterError",
        cause: {
          kind: "ForeignKeyConstraintViolation",
          originalCode: "23503",
          originalMessage: `insert or update on table "FeedbackSource" violates foreign key constraint "${constraintName}"`,
          constraint: { index: constraintName },
        },
      },
    },
  });

describe("createFeedbackSourceWithMappings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  const setupTransaction = () => {
    const txMethods = {
      feedbackSource: {
        create: vi.fn(),
        findUniqueOrThrow: vi.fn(),
      },
      feedbackSourceSurveyScope: { createMany: vi.fn(), deleteMany: vi.fn(), findFirst: vi.fn() },
      feedbackSourceFormbricksMapping: {
        createMany: vi.fn(),
      },
      feedbackSourceFieldMapping: {
        create: vi.fn(),
      },
    };

    vi.mocked(prisma.$transaction).mockImplementation(async (fn) => {
      return (fn as unknown as (tx: typeof txMethods) => Promise<unknown>)(txMethods);
    });

    return txMethods;
  };

  test("creates feedbackSource without mappings", async () => {
    const tx = setupTransaction();
    tx.feedbackSource.create.mockResolvedValue({ id: FEEDBACK_SOURCE_ID, workspaceId: ENV_ID });
    tx.feedbackSource.findUniqueOrThrow.mockResolvedValue(mockFeedbackSourceWithMappingsFromDb);

    const result = await createFeedbackSourceWithMappings(ENV_ID, {
      name: "New",
      type: "formbricks_survey",
      feedbackDirectoryId: FRD_ID,
    });

    expect(tx.feedbackSource.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          name: "New",
          type: "formbricks_survey",
          workspaceId: ENV_ID,
          feedbackDirectoryId: FRD_ID,
        },
      })
    );
    expect(tx.feedbackSourceFormbricksMapping.createMany).not.toHaveBeenCalled();
    expect(tx.feedbackSourceFieldMapping.create).not.toHaveBeenCalled();
    expect(result).toEqual(mockFeedbackSourceWithMappings);
  });

  // ENG-2058: the chosen import mode has to reach the row, or the historical import that reads it
  // back moments later silently falls through to the completedOnly default.
  test("persists importMode on create and selects it back", async () => {
    const tx = setupTransaction();
    tx.feedbackSource.create.mockResolvedValue({ id: FEEDBACK_SOURCE_ID, workspaceId: ENV_ID });
    tx.feedbackSource.findUniqueOrThrow.mockResolvedValue(mockFeedbackSourceWithMappingsFromDb);

    await createFeedbackSourceWithMappings(ENV_ID, {
      name: "New",
      type: "formbricks_survey",
      feedbackDirectoryId: FRD_ID,
      importMode: "all",
    });

    expect(tx.feedbackSource.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ importMode: "all" }) })
    );
    expect(tx.feedbackSource.findUniqueOrThrow).toHaveBeenCalledWith(
      expect.objectContaining({ select: expect.objectContaining({ importMode: true }) })
    );
  });

  test("creates feedbackSource with formbricks mappings", async () => {
    const tx = setupTransaction();
    tx.feedbackSource.create.mockResolvedValue({ id: FEEDBACK_SOURCE_ID, workspaceId: ENV_ID });
    tx.feedbackSourceFormbricksMapping.createMany.mockResolvedValue({});
    tx.feedbackSource.findUniqueOrThrow.mockResolvedValue(mockFeedbackSourceWithMappingsFromDb);

    await createFeedbackSourceWithMappings(
      ENV_ID,
      { name: "FB", type: "formbricks_survey", feedbackDirectoryId: FRD_ID },
      {
        type: "formbricks_survey",
        elementScope: "all",
        surveyScopes: [{ surveyId: SURVEY_ID, elementScope: "all" }],
        mappings: [
          { surveyId: SURVEY_ID, elementId: "el-1", hubFieldType: "text" },
          { surveyId: SURVEY_ID, elementId: "el-2", hubFieldType: "nps" },
        ],
      }
    );

    expect(tx.feedbackSource.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ elementScope: "all" }) })
    );
    const source = { feedbackSourceId: FEEDBACK_SOURCE_ID, workspaceId: ENV_ID, surveyId: SURVEY_ID };
    expect(tx.feedbackSourceSurveyScope.createMany).toHaveBeenCalledWith({
      data: [{ ...source, elementScope: "all" }],
    });
    expect(tx.feedbackSourceFormbricksMapping.createMany).toHaveBeenCalledWith({
      data: [
        { ...source, elementId: "el-1", hubFieldType: "text" },
        { ...source, elementId: "el-2", hubFieldType: "nps" },
      ],
    });
  });

  test("creates feedbackSource with field mappings", async () => {
    const tx = setupTransaction();
    tx.feedbackSource.create.mockResolvedValue({ id: FEEDBACK_SOURCE_ID, workspaceId: ENV_ID });
    tx.feedbackSourceFieldMapping.create.mockResolvedValue({});
    tx.feedbackSource.findUniqueOrThrow.mockResolvedValue({
      ...mockFeedbackSource,
      formbricksMappings: [],
      fieldMappings: [],
    });

    await createFeedbackSourceWithMappings(
      ENV_ID,
      { name: "CSV", type: "csv", feedbackDirectoryId: FRD_ID },
      {
        type: "field",
        mappings: [{ sourceFieldId: "col-1", targetFieldId: "value_text" }],
      }
    );

    expect(tx.feedbackSourceFieldMapping.create).toHaveBeenCalledTimes(1);
    expect(tx.feedbackSourceFieldMapping.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          feedbackSourceId: FEEDBACK_SOURCE_ID,
          workspaceId: ENV_ID,
          sourceFieldId: "col-1",
          targetFieldId: "value_text",
        }),
      })
    );
  });

  test("throws FEEDBACK_SOURCE_NAME_DUPLICATE on FeedbackSource name unique violation", async () => {
    vi.mocked(prisma.$transaction).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint", {
        code: "P2002",
        clientVersion: "5.0.0",
        meta: {
          driverAdapterError: { cause: { constraint: { fields: ["workspaceId", "name"] } } },
        },
      })
    );

    await expect(
      createFeedbackSourceWithMappings(ENV_ID, {
        name: "Dup",
        type: "formbricks_survey",
        feedbackDirectoryId: FRD_ID,
      })
    ).rejects.toThrow(new InvalidInputError("FEEDBACK_SOURCE_NAME_DUPLICATE"));
  });

  test("throws FEEDBACK_SOURCE_FORMBRICKS_MAPPING_DUPLICATE on mapping unique violation", async () => {
    vi.mocked(prisma.$transaction).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint", {
        code: "P2002",
        clientVersion: "5.0.0",
        meta: {
          driverAdapterError: {
            cause: { constraint: { fields: ["workspaceId", "feedbackSourceId", "surveyId", "elementId"] } },
          },
        },
      })
    );

    await expect(
      createFeedbackSourceWithMappings(ENV_ID, {
        name: "Dup mapping",
        type: "formbricks_survey",
        feedbackDirectoryId: FRD_ID,
      })
    ).rejects.toThrow(new InvalidInputError("FEEDBACK_SOURCE_FORMBRICKS_MAPPING_DUPLICATE"));
  });

  test("throws FEEDBACK_SOURCE_FIELD_MAPPING_DUPLICATE on field mapping unique violation", async () => {
    vi.mocked(prisma.$transaction).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint", {
        code: "P2002",
        clientVersion: "5.0.0",
        // Real Prisma 7 + adapter-pg shape: no meta.target, and columns are the @map()-ed DB names
        // (source_field_id / target_field_id) — verifies the helper's mapped-column handling.
        meta: {
          driverAdapterError: {
            cause: {
              constraint: {
                fields: ["workspaceId", "feedbackSourceId", "source_field_id", "target_field_id"],
              },
            },
          },
        },
      })
    );

    await expect(
      createFeedbackSourceWithMappings(ENV_ID, {
        name: "Dup field mapping",
        type: "csv",
        feedbackDirectoryId: FRD_ID,
      })
    ).rejects.toThrow(new InvalidInputError("FEEDBACK_SOURCE_FIELD_MAPPING_DUPLICATE"));
  });

  test("throws FEEDBACK_SOURCE_NAME_DUPLICATE on a unique violation without target meta", async () => {
    vi.mocked(prisma.$transaction).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Unique constraint", {
        code: "P2002",
        clientVersion: "5.0.0",
      })
    );

    await expect(
      createFeedbackSourceWithMappings(ENV_ID, {
        name: "Dup",
        type: "formbricks_survey",
        feedbackDirectoryId: FRD_ID,
      })
    ).rejects.toThrow(new InvalidInputError("FEEDBACK_SOURCE_NAME_DUPLICATE"));
  });

  test("throws FEEDBACK_SOURCE_DIRECTORY_NOT_ASSIGNED_TO_WORKSPACE on composite FK violation", async () => {
    vi.mocked(prisma.$transaction).mockRejectedValue(
      makeForeignKeyError("FeedbackSource_feedbackDirectoryId_workspaceId_fkey")
    );

    await expect(
      createFeedbackSourceWithMappings(ENV_ID, {
        name: "Unassigned directory",
        type: "csv",
        feedbackDirectoryId: FRD_ID,
      })
    ).rejects.toThrow(new InvalidInputError("FEEDBACK_SOURCE_DIRECTORY_NOT_ASSIGNED_TO_WORKSPACE"));
  });

  test("maps the column-only fallback shape (no exact constraint name) to the typed error", async () => {
    // Some Prisma/meta shapes expose the columns + model but not the constraint name; the anchored
    // fallback (FeedbackSource + feedbackDirectoryId + workspaceId) must still classify it.
    vi.mocked(prisma.$transaction).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Foreign key constraint violated", {
        code: "P2003",
        clientVersion: "7.8.0",
        meta: { modelName: "FeedbackSource", field_name: "feedbackDirectoryId_workspaceId" },
      })
    );

    await expect(
      createFeedbackSourceWithMappings(ENV_ID, {
        name: "Column-only meta",
        type: "csv",
        feedbackDirectoryId: FRD_ID,
      })
    ).rejects.toThrow(new InvalidInputError("FEEDBACK_SOURCE_DIRECTORY_NOT_ASSIGNED_TO_WORKSPACE"));
  });

  test("throws DatabaseError on an unrelated foreign-key violation", async () => {
    vi.mocked(prisma.$transaction).mockRejectedValue(
      makeForeignKeyError("FeedbackSourceFormbricksMapping_surveyId_workspaceId_fkey")
    );

    await expect(
      createFeedbackSourceWithMappings(ENV_ID, {
        name: "Bad survey",
        type: "formbricks_survey",
        feedbackDirectoryId: FRD_ID,
      })
    ).rejects.toThrow(DatabaseError);
  });

  test("throws DatabaseError on generic Prisma error", async () => {
    vi.mocked(prisma.$transaction).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("DB error", {
        code: "P1001",
        clientVersion: "5.0.0",
      })
    );

    await expect(
      createFeedbackSourceWithMappings(ENV_ID, { name: "Fail", type: "csv", feedbackDirectoryId: FRD_ID })
    ).rejects.toThrow(DatabaseError);
  });

  test("rethrows non-Prisma errors", async () => {
    vi.mocked(prisma.$transaction).mockRejectedValue(new Error("boom"));

    await expect(
      createFeedbackSourceWithMappings(ENV_ID, { name: "Fail", type: "csv", feedbackDirectoryId: FRD_ID })
    ).rejects.toThrow("boom");
  });
});
