import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import {
  deleteFeedbackSource,
  getFeedbackSourceWithMappingsById,
  getFeedbackSourcesBySurveyId,
  getFeedbackSourcesToReconcile,
  getFeedbackSourcesWithMappings,
  updateFeedbackSource,
} from "./service";
import {
  ENV_ID,
  FEEDBACK_SOURCE_ID,
  SURVEY_ID,
  mockFeedbackSource,
  mockFeedbackSourceWithMappings,
  mockFeedbackSourceWithMappingsFromDb,
} from "./service-test-fixtures";

vi.mock("@formbricks/database", () => ({
  prisma: {
    feedbackSource: {
      findMany: vi.fn(),
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    feedbackSourceFormbricksMapping: {
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
    feedbackSourceFieldMapping: {
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}));

vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(),
}));

vi.mock("@formbricks/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() },
}));

describe("getFeedbackSourcesWithMappings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("returns feedbackSources for the given environment", async () => {
    vi.mocked(prisma.feedbackSource.findMany).mockResolvedValue([
      mockFeedbackSourceWithMappingsFromDb,
    ] as never);

    const result = await getFeedbackSourcesWithMappings(ENV_ID);

    expect(prisma.feedbackSource.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId: ENV_ID },
        orderBy: { createdAt: "desc" },
      })
    );
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe(FEEDBACK_SOURCE_ID);
  });

  test("applies pagination when page is provided", async () => {
    vi.mocked(prisma.feedbackSource.findMany).mockResolvedValue([] as never);

    await getFeedbackSourcesWithMappings(ENV_ID, 2);

    expect(prisma.feedbackSource.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: expect.any(Number),
        skip: expect.any(Number),
      })
    );
  });

  test("returns empty array when no feedbackSources exist", async () => {
    vi.mocked(prisma.feedbackSource.findMany).mockResolvedValue([] as never);

    const result = await getFeedbackSourcesWithMappings(ENV_ID);
    expect(result).toEqual([]);
  });

  test("throws DatabaseError on Prisma error", async () => {
    vi.mocked(prisma.feedbackSource.findMany).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("connection error", {
        code: "P1001",
        clientVersion: "5.0.0",
      })
    );

    await expect(getFeedbackSourcesWithMappings(ENV_ID)).rejects.toThrow(DatabaseError);
  });

  test("rethrows non-Prisma errors", async () => {
    vi.mocked(prisma.feedbackSource.findMany).mockRejectedValue(new Error("boom"));

    await expect(getFeedbackSourcesWithMappings(ENV_ID)).rejects.toThrow("boom");
  });
});

describe("getFeedbackSourceWithMappingsById", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("returns the feedbackSource when found", async () => {
    vi.mocked(prisma.feedbackSource.findUnique).mockResolvedValue(
      mockFeedbackSourceWithMappingsFromDb as never
    );

    const result = await getFeedbackSourceWithMappingsById(FEEDBACK_SOURCE_ID, ENV_ID);

    expect(prisma.feedbackSource.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: FEEDBACK_SOURCE_ID, workspaceId: ENV_ID },
      })
    );
    expect(result).toEqual(mockFeedbackSourceWithMappings);
  });

  test("returns null when not found", async () => {
    vi.mocked(prisma.feedbackSource.findUnique).mockResolvedValue(null);

    const result = await getFeedbackSourceWithMappingsById(FEEDBACK_SOURCE_ID, ENV_ID);
    expect(result).toBeNull();
  });

  test("throws DatabaseError on Prisma error", async () => {
    vi.mocked(prisma.feedbackSource.findUnique).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("DB error", {
        code: "P1001",
        clientVersion: "5.0.0",
      })
    );

    await expect(getFeedbackSourceWithMappingsById(FEEDBACK_SOURCE_ID, ENV_ID)).rejects.toThrow(
      DatabaseError
    );
  });

  test("rethrows non-Prisma errors", async () => {
    vi.mocked(prisma.feedbackSource.findUnique).mockRejectedValue(new Error("boom"));

    await expect(getFeedbackSourceWithMappingsById(FEEDBACK_SOURCE_ID, ENV_ID)).rejects.toThrow("boom");
  });
});

describe("getFeedbackSourcesToReconcile", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // Deliberately NOT filtered to active, unlike the publish-path reader. A paused source is exactly
  // the one whose rows must not drift: a question retyped to contactInfo while it is paused would keep
  // its stale mapping, and resuming submits no mappings so nothing would fix it — the first response
  // after the resume would publish that answer.
  test("returns sources of every status, so a paused source's rows still get corrected", async () => {
    vi.mocked(prisma.feedbackSource.findMany).mockResolvedValue([
      mockFeedbackSourceWithMappingsFromDb,
    ] as never);

    const result = await getFeedbackSourcesToReconcile(SURVEY_ID);

    expect(prisma.feedbackSource.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          type: "formbricks_survey",
          formbricksMappings: { some: { surveyId: SURVEY_ID } },
        },
      })
    );
    const [[args]] = vi.mocked(prisma.feedbackSource.findMany).mock.calls;
    expect(args?.where).not.toHaveProperty("status");
    expect(result).toHaveLength(1);
  });
});

describe("getFeedbackSourcesBySurveyId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("returns active formbricks feedbackSources linked to the survey", async () => {
    vi.mocked(prisma.feedbackSource.findMany).mockResolvedValue([
      mockFeedbackSourceWithMappingsFromDb,
    ] as never);

    const result = await getFeedbackSourcesBySurveyId(SURVEY_ID);

    expect(prisma.feedbackSource.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          type: "formbricks_survey",
          status: "active",
          formbricksMappings: { some: { surveyId: SURVEY_ID } },
        },
      })
    );
    expect(result).toHaveLength(1);
  });

  test("returns empty when no feedbackSources match", async () => {
    vi.mocked(prisma.feedbackSource.findMany).mockResolvedValue([] as never);

    const result = await getFeedbackSourcesBySurveyId(SURVEY_ID);
    expect(result).toEqual([]);
  });

  test("throws DatabaseError on Prisma error", async () => {
    vi.mocked(prisma.feedbackSource.findMany).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("DB error", {
        code: "P1001",
        clientVersion: "5.0.0",
      })
    );

    await expect(getFeedbackSourcesBySurveyId(SURVEY_ID)).rejects.toThrow(DatabaseError);
  });

  test("rethrows non-Prisma errors", async () => {
    vi.mocked(prisma.feedbackSource.findMany).mockRejectedValue(new Error("boom"));

    await expect(getFeedbackSourcesBySurveyId(SURVEY_ID)).rejects.toThrow("boom");
  });
});

describe("updateFeedbackSource", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("updates feedbackSource name and returns the result", async () => {
    const updated = { ...mockFeedbackSource, name: "Renamed" };
    vi.mocked(prisma.feedbackSource.update).mockResolvedValue(updated as never);

    const result = await updateFeedbackSource(FEEDBACK_SOURCE_ID, ENV_ID, { name: "Renamed" });

    expect(prisma.feedbackSource.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: FEEDBACK_SOURCE_ID, workspaceId: ENV_ID },
        data: expect.objectContaining({ name: "Renamed" }),
      })
    );
    expect(result.name).toBe("Renamed");
  });

  test("updates feedbackSource status", async () => {
    const updated = { ...mockFeedbackSource, status: "paused" };
    vi.mocked(prisma.feedbackSource.update).mockResolvedValue(updated as never);

    const result = await updateFeedbackSource(FEEDBACK_SOURCE_ID, ENV_ID, { status: "paused" });
    expect(result.status).toBe("paused");
  });

  /**
   * ENG-2058. The select constants are `satisfies Prisma.FeedbackSourceSelect` and the mapper casts
   * the row, so dropping importMode from either one typechecks clean and is simply absent at
   * runtime — the setting would silently stop round-tripping with nothing going red.
   */
  test("persists importMode and selects it back", async () => {
    const updated = { ...mockFeedbackSource, importMode: "all" };
    vi.mocked(prisma.feedbackSource.update).mockResolvedValue(updated as never);

    const result = await updateFeedbackSource(FEEDBACK_SOURCE_ID, ENV_ID, { importMode: "all" });

    expect(prisma.feedbackSource.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ importMode: "all" }),
        select: expect.objectContaining({ importMode: true }),
      })
    );
    expect(result.importMode).toBe("all");
  });

  test("throws ResourceNotFoundError when feedbackSource does not exist", async () => {
    vi.mocked(prisma.feedbackSource.update).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Not found", {
        code: "P2025",
        clientVersion: "5.0.0",
      })
    );

    await expect(updateFeedbackSource(FEEDBACK_SOURCE_ID, ENV_ID, { name: "x" })).rejects.toThrow(
      ResourceNotFoundError
    );
  });

  test("throws DatabaseError on generic Prisma error", async () => {
    vi.mocked(prisma.feedbackSource.update).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("DB error", {
        code: "P1001",
        clientVersion: "5.0.0",
      })
    );

    await expect(updateFeedbackSource(FEEDBACK_SOURCE_ID, ENV_ID, { name: "x" })).rejects.toThrow(
      DatabaseError
    );
  });

  test("rethrows non-Prisma errors", async () => {
    vi.mocked(prisma.feedbackSource.update).mockRejectedValue(new Error("unexpected"));

    await expect(updateFeedbackSource(FEEDBACK_SOURCE_ID, ENV_ID, { name: "x" })).rejects.toThrow(
      "unexpected"
    );
  });
});

describe("deleteFeedbackSource", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("deletes the feedbackSource and returns it", async () => {
    vi.mocked(prisma.feedbackSource.delete).mockResolvedValue(mockFeedbackSource as never);

    const result = await deleteFeedbackSource(FEEDBACK_SOURCE_ID, ENV_ID);

    expect(prisma.feedbackSource.delete).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: FEEDBACK_SOURCE_ID, workspaceId: ENV_ID },
      })
    );
    expect(result.id).toBe(FEEDBACK_SOURCE_ID);
  });

  test("throws ResourceNotFoundError when feedbackSource does not exist", async () => {
    vi.mocked(prisma.feedbackSource.delete).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Not found", {
        code: "P2025",
        clientVersion: "5.0.0",
      })
    );

    await expect(deleteFeedbackSource(FEEDBACK_SOURCE_ID, ENV_ID)).rejects.toThrow(ResourceNotFoundError);
  });

  test("throws DatabaseError on generic Prisma error", async () => {
    vi.mocked(prisma.feedbackSource.delete).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("DB error", {
        code: "P1001",
        clientVersion: "5.0.0",
      })
    );

    await expect(deleteFeedbackSource(FEEDBACK_SOURCE_ID, ENV_ID)).rejects.toThrow(DatabaseError);
  });

  test("rethrows non-Prisma errors", async () => {
    vi.mocked(prisma.feedbackSource.delete).mockRejectedValue(new Error("boom"));

    await expect(deleteFeedbackSource(FEEDBACK_SOURCE_ID, ENV_ID)).rejects.toThrow("boom");
  });
});
