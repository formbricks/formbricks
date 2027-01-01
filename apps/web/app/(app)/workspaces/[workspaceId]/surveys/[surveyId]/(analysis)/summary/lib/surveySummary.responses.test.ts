import { mockBaseSurvey, mockResponses, mockSurveyId } from "./__mocks__/surveySummary-setup";
import { createInMemoryResponseFindMany } from "@/lib/response/__mocks__/response-find-many.mock";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { DatabaseError } from "@formbricks/types/errors";
import { TSurveyElement, TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TSurvey } from "@formbricks/types/surveys/types";
import { getQuotasSummary } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/survey";
import { getDisplayCountBySurveyId } from "@/lib/display/service";
import { getSurvey } from "@/lib/survey/service";
import { getResponsesForSummary, getSurveySummary } from "./surveySummary";

describe("getResponsesForSummary", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getSurvey).mockResolvedValue(mockBaseSurvey);
    vi.mocked(prisma.response.findMany, { partial: true, deep: true }).mockResolvedValue(
      mockResponses.map((r) => ({
        ...r,
        contactId: null,
        personAttributes: {},
      }))
    );
    // React cache is already mocked globally - no need to mock it again
  });

  test("fetches and transforms responses", async () => {
    const limit = 2;
    const result = await getResponsesForSummary(mockSurveyId, limit);

    expect(getSurvey).toHaveBeenCalledWith(mockSurveyId);
    expect(prisma.response.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        take: limit,
        where: { surveyId: mockSurveyId }, // buildWhereClause is mocked to return {}
      })
    );
    expect(result).toHaveLength(mockResponses.length); // Mock returns all, actual would be limited by prisma
    expect(result[0].id).toBe(mockResponses[0].id);
    expect(result[0].contact).toBeNull(); // As per transformation logic
  });

  test("returns empty array if survey not found", async () => {
    vi.mocked(getSurvey).mockResolvedValue(null);
    const result = await getResponsesForSummary(mockSurveyId, 10);
    expect(result).toEqual([]);
  });

  test("throws DatabaseError on prisma failure", async () => {
    vi.mocked(prisma.response.findMany).mockRejectedValue(new Error("DB error"));
    await expect(getResponsesForSummary(mockSurveyId, 10)).rejects.toThrow("DB error");
  });

  test("getResponsesForSummary handles null contact properly", async () => {
    const mockSurvey = { id: "survey-1" } as unknown as TSurvey;
    const mockResponse = {
      id: "response-1",
      data: {},
      updatedAt: new Date(),
      contact: null,
      contactAttributes: {},
      language: "en",
      ttc: {},
      finished: true,
      createdAt: new Date(),
      meta: {},
      variables: {},
      surveyId: "survey-1",
      contactId: null,
      personAttributes: {},
      singleUseId: null,
      ingestFlags: null,
      calBookings: null,
      inviteId: null,
      notShown: null,
      outcome: null,
      isFinished: true,
      displayId: "display-1",
      endingId: null,
      distributionId: null,
      continueKeyHash: null,
      lastAnsweredAt: null,
    };

    vi.mocked(getSurvey).mockResolvedValue(mockSurvey);
    vi.mocked(prisma.response.findMany).mockResolvedValue([mockResponse]);

    const result = await getResponsesForSummary("survey-1", 10);

    expect(result).toHaveLength(1);
    expect(result[0].contact).toBeNull();
    expect(prisma.response.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { surveyId: "survey-1" },
      })
    );
  });

  test("getResponsesForSummary extracts contact id and userId when contact exists", async () => {
    const mockSurvey = { id: "survey-1" } as unknown as TSurvey;
    const mockResponse = {
      id: "response-1",
      data: {},
      updatedAt: new Date(),
      contact: {
        id: "contact-1",
        directoryId: "directory-1",
        attributes: [
          { attributeKey: { key: "userId" }, value: "user-123" },
          { attributeKey: { key: "email" }, value: "test@example.com" },
        ],
      },
      contactAttributes: {},
      language: "en",
      ttc: {},
      finished: true,
      createdAt: new Date(),
      meta: {},
      variables: {},
      surveyId: "survey-1",
      contactId: "contact-1",
      personAttributes: {},
      singleUseId: null,
      ingestFlags: null,
      calBookings: null,
      inviteId: null,
      notShown: null,
      outcome: null,
      isFinished: true,
      displayId: "display-1",
      endingId: null,
      distributionId: null,
      continueKeyHash: null,
      lastAnsweredAt: null,
    };

    vi.mocked(getSurvey).mockResolvedValue(mockSurvey);
    vi.mocked(prisma.response.findMany).mockResolvedValue([mockResponse]);

    const result = await getResponsesForSummary("survey-1", 10);

    expect(result).toHaveLength(1);
    expect(result[0].contact).toEqual({
      id: "contact-1",
      userId: "user-123",
    });
  });

  test("getResponsesForSummary handles contact without userId attribute", async () => {
    const mockSurvey = { id: "survey-1" } as unknown as TSurvey;
    const mockResponse = {
      id: "response-1",
      data: {},
      updatedAt: new Date(),
      contact: {
        id: "contact-1",
        directoryId: "directory-1",
        attributes: [{ attributeKey: { key: "email" }, value: "test@example.com" }],
      },
      contactAttributes: {},
      language: "en",
      ttc: {},
      finished: true,
      createdAt: new Date(),
      meta: {},
      variables: {},
      surveyId: "survey-1",
      contactId: "contact-1",
      personAttributes: {},
      singleUseId: null,
      ingestFlags: null,
      calBookings: null,
      inviteId: null,
      notShown: null,
      outcome: null,
      isFinished: true,
      displayId: "display-1",
      endingId: null,
      distributionId: null,
      continueKeyHash: null,
      lastAnsweredAt: null,
    };

    vi.mocked(getSurvey).mockResolvedValue(mockSurvey);
    vi.mocked(prisma.response.findMany).mockResolvedValue([mockResponse]);

    const result = await getResponsesForSummary("survey-1", 10);

    expect(result).toHaveLength(1);
    expect(result[0].contact).toEqual({
      id: "contact-1",
      userId: undefined,
    });
  });

  test("getResponsesForSummary throws DatabaseError when Prisma throws PrismaClientKnownRequestError", async () => {
    vi.mocked(getSurvey).mockResolvedValue({ id: "survey-1" } as unknown as TSurvey);

    const prismaError = new Prisma.PrismaClientKnownRequestError("Database connection error", {
      code: "P2002",
      clientVersion: "4.0.0",
    });

    vi.mocked(prisma.response.findMany).mockRejectedValue(prismaError);

    await expect(getResponsesForSummary("survey-1", 10)).rejects.toThrow(DatabaseError);
    await expect(getResponsesForSummary("survey-1", 10)).rejects.toThrow("Database connection error");
  });

  test("getResponsesForSummary rethrows non-Prisma errors", async () => {
    vi.mocked(getSurvey).mockResolvedValue({ id: "survey-1" } as unknown as TSurvey);

    const genericError = new Error("Something else went wrong");
    vi.mocked(prisma.response.findMany).mockRejectedValue(genericError);

    await expect(getResponsesForSummary("survey-1", 10)).rejects.toThrow("Something else went wrong");
    await expect(getResponsesForSummary("survey-1", 10)).rejects.toThrow(Error);
    await expect(getResponsesForSummary("survey-1", 10)).rejects.not.toThrow(DatabaseError);
  });

  test("getSurveySummary throws DatabaseError when Prisma throws PrismaClientKnownRequestError from getDisplayCountBySurveyId", async () => {
    vi.mocked(getSurvey).mockResolvedValue({
      id: "survey-1",
      blocks: [],
      questions: [],
      welcomeCard: { enabled: false } as unknown as TSurvey["welcomeCard"],
      languages: [],
    } as unknown as TSurvey);

    // Mock prisma.response.findMany to return empty array so getResponsesForSummary succeeds
    vi.mocked(prisma.response.findMany).mockResolvedValue([]);

    const prismaError = new Prisma.PrismaClientKnownRequestError(
      "Database connection error from display count",
      {
        code: "P2002",
        clientVersion: "4.0.0",
      }
    );

    // Throw Prisma error from getDisplayCountBySurveyId to hit getSurveySummary's catch block
    vi.mocked(getDisplayCountBySurveyId).mockRejectedValue(prismaError);

    await expect(getSurveySummary("survey-1")).rejects.toThrow(DatabaseError);
    await expect(getSurveySummary("survey-1")).rejects.toThrow(
      "Database connection error from display count"
    );
  });

  test("getSurveySummary rethrows non-Prisma errors from getDisplayCountBySurveyId", async () => {
    vi.mocked(getSurvey).mockResolvedValue({
      id: "survey-1",
      blocks: [],
      questions: [],
      welcomeCard: { enabled: false } as unknown as TSurvey["welcomeCard"],
      languages: [],
    } as unknown as TSurvey);

    // Mock prisma.response.findMany to return empty array so getResponsesForSummary succeeds
    vi.mocked(prisma.response.findMany).mockResolvedValue([]);

    const genericError = new Error("Something else went wrong");
    vi.mocked(getDisplayCountBySurveyId).mockRejectedValue(genericError);

    await expect(getSurveySummary("survey-1")).rejects.toThrow("Something else went wrong");
    await expect(getSurveySummary("survey-1")).rejects.toThrow(Error);
    await expect(getSurveySummary("survey-1")).rejects.not.toThrow(DatabaseError);
  });

  test("getSurveySummary counts every response once across batches when ids differ from createdAt order", async () => {
    vi.mocked(getSurvey).mockResolvedValue({
      id: "survey-1",
      blocks: [],
      questions: [],
      welcomeCard: { enabled: false } as unknown as TSurvey["welcomeCard"],
      languages: [],
    } as unknown as TSurvey);

    // 5,100 responses, so the summary needs two 5,000-row batches. Ids follow insertion order but
    // createdAt does not, as with imported responses, and every timestamp is shared by three responses,
    // so the batch boundary falls inside a tie.
    const start = Date.UTC(2026, 0, 1);
    const rows = Array.from({ length: 5100 }, (_, i) => ({
      id: `response-${String(i).padStart(4, "0")}`,
      createdAt: new Date(start + ((i * 7919) % 1700) * 1000),
      data: {},
      updatedAt: new Date(start),
      contact: null,
      contactAttributes: {},
      language: "en",
      ttc: {},
      finished: true,
    }));
    vi.mocked(prisma.response.findMany).mockImplementation(createInMemoryResponseFindMany(rows) as never);
    vi.mocked(getDisplayCountBySurveyId).mockResolvedValue(5100);
    vi.mocked(getQuotasSummary).mockResolvedValue([]);

    const result = await getSurveySummary("survey-1");

    const batches = await Promise.all(
      vi.mocked(prisma.response.findMany).mock.results.map((call) => call.value as Promise<typeof rows>)
    );
    const fetchedIds = batches.flat().map((response) => response.id);
    expect(batches).toHaveLength(2);
    expect(fetchedIds).toHaveLength(rows.length);
    expect(new Set(fetchedIds).size).toBe(rows.length);
    expect(result.meta.totalResponses).toBe(5100);
  });

  // ENG-3754: the summary folds each batch in before it fetches the next, so it never holds every
  // response. A response's answers throw if read once a later batch has been fetched.
  test("getSurveySummary reads each batch's responses before it fetches the next batch", async () => {
    const openText = {
      id: "q1",
      type: TSurveyElementTypeEnum.OpenText,
      headline: { default: "Tell us more" },
      required: false,
      inputType: "text",
      charLimit: { enabled: false },
    } as unknown as TSurveyElement;
    vi.mocked(getSurvey).mockResolvedValue({
      ...mockBaseSurvey,
      blocks: [{ id: "blk", name: "Block", elements: [openText] }] as unknown as TSurvey["blocks"],
    });

    let fetchCount = 0;
    const fetchedIn = new WeakMap<object, number>();
    const start = Date.UTC(2026, 0, 1);
    const rows = Array.from({ length: 5100 }, (_, i) => ({
      id: `response-${String(i).padStart(4, "0")}`,
      createdAt: new Date(start + i * 1000),
      data: new Proxy<Record<string, unknown>>(
        { q1: `answer ${i}` },
        {
          get: (target, key, receiver) => {
            if ((fetchedIn.get(receiver) ?? fetchCount) < fetchCount) {
              throw new Error("read a response after the next batch was fetched");
            }
            return Reflect.get(target, key, receiver) as unknown;
          },
        }
      ),
      updatedAt: new Date(start),
      contact: null,
      contactAttributes: {},
      language: "en",
      ttc: {},
      finished: true,
    }));
    const findMany = createInMemoryResponseFindMany(rows);
    const trackedFindMany: typeof findMany = async (args) => {
      const batch = await findMany(args);
      fetchCount++;
      batch.forEach((row) => fetchedIn.set(row.data, fetchCount));
      return batch;
    };
    vi.mocked(prisma.response.findMany).mockImplementation(trackedFindMany as never);
    vi.mocked(getDisplayCountBySurveyId).mockResolvedValue(5100);
    vi.mocked(getQuotasSummary).mockResolvedValue([]);

    const result = await getSurveySummary(mockSurveyId);

    expect(fetchCount).toBe(2);
    expect(result.meta.totalResponses).toBe(5100);
    expect(result.summary[0]).toMatchObject({ responseCount: 5100 });
  });

  test("getResponsesForSummary applies cursor-based pagination without replacing the filter", async () => {
    const mockSurvey = { id: "survey-1" } as unknown as TSurvey;
    const mockResponse = {
      id: "response-2",
      data: {},
      updatedAt: new Date(),
      contact: null,
      contactAttributes: {},
      language: "en",
      ttc: {},
      finished: true,
      createdAt: new Date(),
      meta: {},
      variables: {},
      surveyId: "survey-1",
      contactId: null,
      personAttributes: {},
      singleUseId: null,
      ingestFlags: null,
      calBookings: null,
      inviteId: null,
      notShown: null,
      outcome: null,
      isFinished: true,
      displayId: "display-1",
      endingId: null,
      distributionId: null,
      continueKeyHash: null,
      lastAnsweredAt: null,
    };

    vi.mocked(getSurvey).mockResolvedValue(mockSurvey);
    vi.mocked(prisma.response.findMany).mockResolvedValue([mockResponse]);

    const result = await getResponsesForSummary("survey-1", 10, undefined, {
      id: "cursor-response-id",
      createdAt: new Date(Date.UTC(2026, 0, 1)),
    });

    expect(result).toHaveLength(1);
    expect(result[0].id).toBe("response-2");

    // The cursor condition is ANDed with the filter's where instead of overwriting part of it.
    expect(prisma.response.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { AND: [{ surveyId: "survey-1" }, expect.anything()] },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      })
    );
  });
  // ENG-3754: a filtered summary counts each batch's displays before it fetches the next batch, so it
  // never holds every matching id. The display count is one row per response, so the counts add up.
  test("getSurveySummary counts a filtered summary's displays one batch at a time", async () => {
    vi.mocked(getSurvey).mockResolvedValue({
      id: "survey-1",
      blocks: [],
      questions: [],
      welcomeCard: { enabled: false } as unknown as TSurvey["welcomeCard"],
      languages: [],
    } as unknown as TSurvey);
    const start = Date.UTC(2026, 0, 1);
    const rows = Array.from({ length: 5100 }, (_, i) => ({
      id: `response-${String(i).padStart(4, "0")}`,
      createdAt: new Date(start + i * 1000),
      data: {},
      updatedAt: new Date(start),
      contact: null,
      contactAttributes: {},
      language: "en",
      ttc: {},
      finished: true,
    }));
    // Records when each fetch starts and each count finishes, so the test fails if the ids are
    // kept and counted later.
    const events: string[] = [];
    const findMany = createInMemoryResponseFindMany(rows);
    const trackedFindMany: typeof findMany = async (args) => {
      events.push("fetch");
      return findMany(args);
    };
    vi.mocked(prisma.response.findMany).mockImplementation(trackedFindMany as never);
    vi.mocked(getDisplayCountBySurveyId).mockImplementation(async (_surveyId, filters) => {
      await Promise.resolve();
      events.push("count done");
      return (filters?.responseIds?.length ?? 0) * 2;
    });
    vi.mocked(getQuotasSummary).mockResolvedValue([]);
    const createdAt = { min: new Date(start), max: new Date(start + 10_000_000) };

    const result = await getSurveySummary("survey-1", { finished: true, createdAt });

    expect(events).toEqual(["fetch", "count done", "fetch", "count done"]);
    const calls = vi.mocked(getDisplayCountBySurveyId).mock.calls;
    expect(calls.map(([, filters]) => filters?.responseIds?.length)).toEqual([5000, 100]);
    expect(calls.every(([, filters]) => filters?.createdAt === createdAt)).toBe(true);
    expect(new Set(calls.flatMap(([, filters]) => filters?.responseIds ?? [])).size).toBe(5100);
    expect(result.meta.displayCount).toBe(10200);
  });
});
