import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError, InvalidInputError, ResourceNotFoundError } from "@formbricks/types/errors";
import { updateFeedbackSourceWithMappings } from "./service";
import {
  ENV_ID,
  FEEDBACK_SOURCE_ID,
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

describe("updateFeedbackSourceWithMappings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // The source's status as the transaction would leave it, tracked across both write methods so a test
  // can assert the outcome rather than which Prisma call produced it.
  let trackedStatus: string;
  const persistedStatus = () => trackedStatus;

  const setupTransaction = (initialStatus = "active") => {
    trackedStatus = initialStatus;

    const applyStatus = (args: { where?: { status?: string }; data?: { status?: string } }) => {
      if (args.data?.status === undefined) return { count: 0 };
      // Mirror the where filter: a scoped write only lands when the current status matches.
      if (args.where?.status !== undefined && args.where.status !== trackedStatus) return { count: 0 };
      trackedStatus = args.data.status;
      return { count: 1 };
    };

    const txMethods = {
      feedbackSource: {
        update: vi.fn(applyStatus),
        // The error -> active reset runs as its own updateMany, so that a healthy source is a no-op
        // rather than a P2025 from a `status` filter on the main update.
        updateMany: vi.fn(applyStatus),
        findUniqueOrThrow: vi.fn(),
      },
      feedbackSourceSurveyScope: { createMany: vi.fn(), deleteMany: vi.fn(), findFirst: vi.fn() },
      feedbackSourceFormbricksMapping: {
        createMany: vi.fn(),
        deleteMany: vi.fn(),
      },
      feedbackSourceFieldMapping: {
        create: vi.fn(),
        deleteMany: vi.fn(),
      },
    };

    vi.mocked(prisma.$transaction).mockImplementation(async (fn) => {
      return (fn as unknown as (tx: typeof txMethods) => Promise<unknown>)(txMethods);
    });

    return txMethods;
  };

  test("updates feedbackSource name without changing mappings", async () => {
    const tx = setupTransaction();
    tx.feedbackSource.findUniqueOrThrow.mockResolvedValue(mockFeedbackSourceWithMappingsFromDb);

    const result = await updateFeedbackSourceWithMappings(FEEDBACK_SOURCE_ID, ENV_ID, { name: "Updated" });

    expect(tx.feedbackSource.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: FEEDBACK_SOURCE_ID, workspaceId: ENV_ID },
        data: expect.objectContaining({ name: "Updated" }),
      })
    );
    expect(tx.feedbackSourceFormbricksMapping.deleteMany).not.toHaveBeenCalled();
    expect(tx.feedbackSourceFieldMapping.deleteMany).not.toHaveBeenCalled();
    expect(result).toEqual(mockFeedbackSourceWithMappings);
  });

  test("replaces formbricks mappings when provided", async () => {
    const tx = setupTransaction();
    tx.feedbackSourceFormbricksMapping.deleteMany.mockResolvedValue({ count: 1 });
    tx.feedbackSourceFormbricksMapping.createMany.mockResolvedValue({});
    tx.feedbackSource.findUniqueOrThrow.mockResolvedValue(mockFeedbackSourceWithMappingsFromDb);

    await updateFeedbackSourceWithMappings(
      FEEDBACK_SOURCE_ID,
      ENV_ID,
      { name: "Updated" },
      {
        type: "formbricks_survey",
        elementScope: "all",
        surveyScopes: [{ surveyId: SURVEY_ID, elementScope: "all" }],
        mappings: [{ surveyId: SURVEY_ID, elementId: "el-new", hubFieldType: "nps" }],
      }
    );

    expect(tx.feedbackSourceFormbricksMapping.deleteMany).toHaveBeenCalledWith({
      where: { feedbackSourceId: FEEDBACK_SOURCE_ID, workspaceId: ENV_ID, surveyId: { in: [SURVEY_ID] } },
    });
    expect(tx.feedbackSourceFormbricksMapping.createMany).toHaveBeenCalledTimes(1);
    // Re-derived on every save in the same transaction as the rows: this is also what gives sources
    // created before the column existed their real scope.
    expect(tx.feedbackSource.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ elementScope: "all" }) })
    );
  });

  // ENG-2064: nothing else clears `status`. The edit modal sends only {name, importMode}, `status` is
  // optional on the input so Prisma leaves it alone, and getFeedbackSourcesBySurveyId filters on
  // "active" — so a source reconciliation flagged `error` was repaired by a re-map and then stayed
  // dark forever, reachable only through the unrelated pause/resume toggle.
  const seedUpdateTransaction = (initialStatus = "active") => {
    const tx = setupTransaction(initialStatus);
    tx.feedbackSourceFormbricksMapping.deleteMany.mockResolvedValue({ count: 1 });
    tx.feedbackSourceFormbricksMapping.createMany.mockResolvedValue({});
    tx.feedbackSource.findUniqueOrThrow.mockResolvedValue(mockFeedbackSourceWithMappingsFromDb);
    return tx;
  };
  const formbricksMappings = {
    type: "formbricks_survey" as const,
    elementScope: "all" as const,
    surveyScopes: [{ surveyId: SURVEY_ID, elementScope: "all" as const }],
    mappings: [{ surveyId: SURVEY_ID, elementId: "el-new", hubFieldType: "nps" as const }],
  };

  test("returns an errored source to active when a re-map gives it rows again", async () => {
    // Seeded `error`: from `active` the scoped reset matches nothing, so the transition never ran.
    const tx = seedUpdateTransaction("error");

    await updateFeedbackSourceWithMappings(
      FEEDBACK_SOURCE_ID,
      ENV_ID,
      { name: "Updated" },
      formbricksMappings
    );

    // updateMany, not update: `status` in the where of the main update would miss every healthy
    // source and throw P2025 on the normal save path.
    expect(tx.feedbackSource.updateMany).toHaveBeenCalledWith({
      where: { id: FEEDBACK_SOURCE_ID, workspaceId: ENV_ID, status: "error" },
      data: { status: "active" },
    });
    expect(persistedStatus()).toBe("active");
  });

  test("leaves status alone when the caller set it explicitly", async () => {
    const tx = seedUpdateTransaction();

    // The pause/resume toggle. Reviving a source it just paused would fight the operator.
    await updateFeedbackSourceWithMappings(
      FEEDBACK_SOURCE_ID,
      ENV_ID,
      { name: "Updated", status: "paused" },
      formbricksMappings
    );

    expect(tx.feedbackSource.updateMany).not.toHaveBeenCalled();
  });

  test("does not revive a source when the save supplies no mappings", async () => {
    const tx = seedUpdateTransaction();

    await updateFeedbackSourceWithMappings(FEEDBACK_SOURCE_ID, ENV_ID, { name: "Renamed only" });

    // A rename does not repair anything, so there is nothing to come back from.
    expect(tx.feedbackSource.updateMany).not.toHaveBeenCalled();
  });

  test("replaces field mappings when provided", async () => {
    // Starts errored: a csv save must not clear a flag only the formbricks reconciler can set.
    const tx = setupTransaction("error");
    tx.feedbackSourceFieldMapping.deleteMany.mockResolvedValue({ count: 1 });
    tx.feedbackSourceFieldMapping.create.mockResolvedValue({});
    tx.feedbackSource.findUniqueOrThrow.mockResolvedValue({
      ...mockFeedbackSource,
      formbricksMappings: [],
      fieldMappings: [],
    });

    await updateFeedbackSourceWithMappings(
      FEEDBACK_SOURCE_ID,
      ENV_ID,
      { name: "CSV Updated" },
      {
        type: "field",
        mappings: [{ sourceFieldId: "col-x", targetFieldId: "value_number" }],
      }
    );

    expect(tx.feedbackSourceFieldMapping.deleteMany).toHaveBeenCalledWith({
      where: { feedbackSourceId: FEEDBACK_SOURCE_ID, workspaceId: ENV_ID },
    });
    expect(tx.feedbackSourceFieldMapping.create).toHaveBeenCalledTimes(1);
    // The outcome, not the persistence call: an errored source is still errored afterwards.
    //
    // `status: "error"` is written by exactly one thing, the formbricks mapping reconciler, so saving
    // FIELD mappings cannot be repairing an error it could have caused — and the update action accepts
    // fieldMappings regardless of source type. `persistedStatus` follows both `update` and `updateMany`,
    // so this still holds if the clear moves between them.
    expect(persistedStatus()).toBe("error");
  });

  test("throws ResourceNotFoundError when feedbackSource does not exist", async () => {
    vi.mocked(prisma.$transaction).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Not found", {
        code: "P2025",
        clientVersion: "5.0.0",
      })
    );

    await expect(updateFeedbackSourceWithMappings(FEEDBACK_SOURCE_ID, ENV_ID, { name: "x" })).rejects.toThrow(
      ResourceNotFoundError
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
      updateFeedbackSourceWithMappings(FEEDBACK_SOURCE_ID, ENV_ID, { name: "Dup" })
    ).rejects.toThrow(new InvalidInputError("FEEDBACK_SOURCE_NAME_DUPLICATE"));
  });

  test("throws FEEDBACK_SOURCE_FORMBRICKS_MAPPING_DUPLICATE on formbricks mapping unique violation", async () => {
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

    await expect(updateFeedbackSourceWithMappings(FEEDBACK_SOURCE_ID, ENV_ID, { name: "x" })).rejects.toThrow(
      new InvalidInputError("FEEDBACK_SOURCE_FORMBRICKS_MAPPING_DUPLICATE")
    );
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

    await expect(updateFeedbackSourceWithMappings(FEEDBACK_SOURCE_ID, ENV_ID, { name: "x" })).rejects.toThrow(
      new InvalidInputError("FEEDBACK_SOURCE_FIELD_MAPPING_DUPLICATE")
    );
  });

  test("throws DatabaseError on generic Prisma error", async () => {
    vi.mocked(prisma.$transaction).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("DB error", {
        code: "P1001",
        clientVersion: "5.0.0",
      })
    );

    await expect(updateFeedbackSourceWithMappings(FEEDBACK_SOURCE_ID, ENV_ID, { name: "x" })).rejects.toThrow(
      DatabaseError
    );
  });

  test("rethrows non-Prisma errors", async () => {
    vi.mocked(prisma.$transaction).mockRejectedValue(new Error("boom"));

    await expect(updateFeedbackSourceWithMappings(FEEDBACK_SOURCE_ID, ENV_ID, { name: "x" })).rejects.toThrow(
      "boom"
    );
  });
});
