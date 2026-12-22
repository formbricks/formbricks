import {
  createMockCurrentResponse,
  createMockResponseInput,
  mockResponseId,
} from "./__mocks__/service-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { TCalBooking } from "@formbricks/types/cal-booking";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TClientResponseUpdateInput } from "@formbricks/types/responses";
import { drainDeletionCleanups } from "@/modules/deletion-cleanup/lib/drain";
import { enqueueResponsesDeletionCleanups } from "@/modules/deletion-cleanup/lib/enqueue";
import { getSurvey } from "../survey/service";
import { getSurveyFilteringValues } from "./filtering-values";
import { deleteResponse, getResponseFilteringValues, updateResponse } from "./service";

describe("updateResponse", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("data merging behavior", () => {
    test("should merge new data with existing data", async () => {
      const currentResponse = createMockCurrentResponse({
        data: { question1: "answer1" },
      });

      const responseInput = createMockResponseInput({
        data: { question2: "answer2" },
        finished: false,
      });

      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue({
        ...currentResponse,
        data: { question1: "answer1", question2: "answer2" },
      });

      await updateResponse(mockResponseId, responseInput);

      expect(prisma.response.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            data: { question1: "answer1", question2: "answer2" },
          }),
        })
      );
    });

    test("preserves stored data and language when the input omits them", async () => {
      // The management API accepts partial bodies (e.g. `{ "finished": true }`), so `data` and
      // `language` can both be absent. Absent must mean "leave the stored column alone" — never
      // overwrite it with an empty value (ENG-2425).
      const currentResponse = createMockCurrentResponse({
        data: { question1: "answer1" },
        language: "de-DE",
      }) as unknown as NonNullable<Awaited<ReturnType<typeof prisma.response.findUnique>>>;

      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue(currentResponse);

      await updateResponse(mockResponseId, { finished: true });

      expect(prisma.response.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            finished: true,
            data: { question1: "answer1" },
            // undefined is a Prisma no-op; null or "" would wipe the stored language
            language: undefined,
          }),
        })
      );
    });
  });

  describe("variables merging behavior", () => {
    test("should merge new variables with existing variables", async () => {
      const currentResponse = createMockCurrentResponse({
        variables: { var1: "value1" },
      });

      const responseInput = createMockResponseInput({
        variables: { var2: "value2" },
        finished: false,
      });

      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockResolvedValue({
        ...currentResponse,
        variables: { var1: "value1", var2: "value2" },
      });

      await updateResponse(mockResponseId, responseInput);

      expect(prisma.response.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            variables: { var1: "value1", var2: "value2" },
          }),
        })
      );
    });
  });

  describe("error handling", () => {
    test("should throw ResourceNotFoundError when response does not exist", async () => {
      vi.mocked(prisma.response.findUnique).mockResolvedValue(null);

      const responseInput = createMockResponseInput();

      await expect(updateResponse(mockResponseId, responseInput)).rejects.toThrow(ResourceNotFoundError);
    });

    test("should throw DatabaseError on Prisma errors", async () => {
      const currentResponse = createMockCurrentResponse();
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("Database error", {
          code: "P2002",
          clientVersion: "5.0.0",
        })
      );

      const responseInput = createMockResponseInput();

      await expect(updateResponse(mockResponseId, responseInput)).rejects.toThrow(DatabaseError);
    });

    test("should throw ResourceNotFoundError when response is deleted during update", async () => {
      const currentResponse = createMockCurrentResponse();
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("Record to update not found", {
          code: PrismaErrorType.RecordNotFound,
          clientVersion: "5.0.0",
        })
      );

      const responseInput = createMockResponseInput();

      await expect(updateResponse(mockResponseId, responseInput)).rejects.toThrow(ResourceNotFoundError);
    });

    test("should throw ResourceNotFoundError when Prisma reports a missing response record", async () => {
      const currentResponse = createMockCurrentResponse();
      vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
      vi.mocked(prisma.response.update).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("Record does not exist", {
          code: PrismaErrorType.RecordNotFound,
          clientVersion: "5.0.0",
        })
      );

      const responseInput = createMockResponseInput();

      await expect(updateResponse(mockResponseId, responseInput)).rejects.toThrow(ResourceNotFoundError);
    });
  });
});

describe("deleteResponse", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(enqueueResponsesDeletionCleanups).mockResolvedValue({ drainNowIds: ["cln-1"] });
  });

  // The survey's only upload element was deleted, so no current element id matches the answer it left.
  // Its key is filed under the response's own survey, which is what makes the file this response's to
  // delete; matching on current element ids alone orphaned it in storage for good.
  test("queues file and Hub cleanup in the transaction and drains the files after commit", async () => {
    const ownFile = "/storage/workspace-123/private/surveys/survey-123/elements/removed-upload/a.png";
    const deletedRow = {
      ...createMockCurrentResponse({ displayId: null, data: { "removed-upload": [ownFile] } }),
      quotaLinks: [],
    };
    const tx = {
      response: { delete: vi.fn().mockResolvedValue(deletedRow) },
      survey: {
        findUnique: vi.fn().mockResolvedValue({
          blocks: [],
          questions: [],
          workspaceId: "workspace-123",
          workspace: { organizationId: "org-123" },
        }),
      },
    };
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(tx as never));

    await deleteResponse(mockResponseId);

    expect(tx.survey.findUnique).toHaveBeenCalledWith({
      where: { id: "survey-123" },
      select: {
        blocks: true,
        questions: true,
        workspaceId: true,
        workspace: { select: { organizationId: true } },
      },
    });
    expect(enqueueResponsesDeletionCleanups).toHaveBeenCalledWith(tx, {
      organizationId: "org-123",
      workspaceId: "workspace-123",
      surveys: [{ surveyId: "survey-123", responseIds: [mockResponseId], fileUrls: [ownFile] }],
    });
    expect(drainDeletionCleanups).toHaveBeenCalledWith({ ids: ["cln-1"] });
  });

  test("rolls back the delete when cleanup cannot be queued, and drains nothing", async () => {
    const deletedRow = {
      ...createMockCurrentResponse({ displayId: null, data: {} }),
      quotaLinks: [],
    };
    vi.mocked(prisma.$transaction).mockImplementation(async (callback) =>
      callback({
        response: { delete: vi.fn().mockResolvedValue(deletedRow) },
        survey: {
          findUnique: vi.fn().mockResolvedValue({
            blocks: [],
            questions: [],
            workspaceId: "workspace-123",
            workspace: { organizationId: "org-123" },
          }),
        },
      } as never)
    );
    vi.mocked(enqueueResponsesDeletionCleanups).mockRejectedValueOnce(new Error("queue unavailable"));

    await expect(deleteResponse(mockResponseId)).rejects.toThrow("queue unavailable");

    expect(drainDeletionCleanups).not.toHaveBeenCalled();
  });
});

/**
 * The details a Cal.com element reported live in `Response.calBookings`, by Question ID. An update merges
 * them the way it merges `data`: a booking in the payload replaces that question's stored one, and the
 * other questions' bookings stay.
 */
describe("updateResponse — Cal.com booking details", () => {
  const first = { status: "booked", startTime: "2026-11-05T10:00:00.000Z" } as const;
  const second = { status: "booked", startTime: "2026-11-06T09:00:00.000Z" } as const;
  const updateArgs = () => vi.mocked(prisma.response.update).mock.calls[0][0] as { data: unknown };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  /** `stored` bookings sit beside the `booked` answers they belong to, as a real response holds them. */
  const run = async (stored: Record<string, TCalBooking> | null, input: TClientResponseUpdateInput) => {
    const storedData = Object.fromEntries(Object.keys(stored ?? {}).map((id) => [id, "booked"]));
    const currentResponse = createMockCurrentResponse({ calBookings: stored, data: storedData });
    const {
      calBookings: _calBookings,
      ingestFlags: _ingestFlags,
      notShown: _notShown,
      ...returned
    } = currentResponse;
    vi.mocked(prisma.response.findUnique).mockResolvedValue(currentResponse);
    // The update's own `select` has no `calBookings`, so that is what the database hands back.
    vi.mocked(prisma.response.update).mockResolvedValue(returned as never);
    return updateResponse(mockResponseId, input);
  };

  test("reads the stored column for the merge, and does not return it", async () => {
    const result = await run(null, createMockResponseInput());

    expect(vi.mocked(prisma.response.findUnique).mock.calls[0][0]).toMatchObject({
      select: { calBookings: true },
    });
    expect(vi.mocked(prisma.response.update).mock.calls[0][0]).toMatchObject({
      select: expect.not.objectContaining({ calBookings: true }),
    });
    expect(result).not.toHaveProperty("calBookings");
  });

  test("keeps the stored bookings of other questions and adds the new one", async () => {
    await run(
      { cal1: first },
      createMockResponseInput({ data: { cal2: "booked" }, calBookings: { cal2: second } })
    );

    expect(updateArgs().data).toMatchObject({ calBookings: { cal1: first, cal2: second } });
  });

  test("a new booking for the same question replaces the stored one", async () => {
    await run(
      { cal1: first },
      createMockResponseInput({ data: { cal1: "booked" }, calBookings: { cal1: second } })
    );

    expect(updateArgs().data).toMatchObject({ calBookings: { cal1: second } });
  });

  test("leaves the column untouched when the payload carries no booking", async () => {
    await run({ cal1: first }, createMockResponseInput({ data: { q1: "answer" } }));

    expect(updateArgs().data).not.toHaveProperty("calBookings");
  });

  describe("a question the not-shown record lists", () => {
    const notShown = { elements: ["cal1"] };

    beforeEach(() => {
      vi.mocked(prisma.survey.findUnique).mockResolvedValue({
        blocks: [{ id: "b1", elements: [{ id: "cal1" }, { id: "cal2" }] }],
      } as never);
    });

    test("loses its stored booking with its answer, though the payload carries no booking", async () => {
      await run({ cal1: first, cal2: second }, createMockResponseInput({ notShown }));

      expect(updateArgs().data).toMatchObject({ data: { cal2: "booked" }, calBookings: { cal2: second } });
      expect((updateArgs().data as { calBookings: object }).calBookings).not.toHaveProperty("cal1");
    });

    test("does not store a booking the same payload carries for it", async () => {
      await run(
        null,
        createMockResponseInput({ notShown, data: { cal1: "booked" }, calBookings: { cal1: first } })
      );

      expect((updateArgs().data as { calBookings: object }).calBookings).toEqual({});
    });
  });
});

describe("getResponseFilteringValues", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("derives the values from the loaded survey without reading every response (ENG-3755)", async () => {
    const values = {
      contactAttributes: {},
      meta: {},
      hiddenFields: {},
      reservedValues: {},
      variableValues: {},
    };
    vi.mocked(getSurveyFilteringValues).mockResolvedValue(values);

    await expect(getResponseFilteringValues("survey-123")).resolves.toBe(values);

    expect(getSurvey).toHaveBeenCalledWith("survey-123");
    expect(getSurveyFilteringValues).toHaveBeenCalledWith(expect.objectContaining({ id: "survey-123" }));
    expect(prisma.response.findMany).not.toHaveBeenCalled();
  });

  test("throws ResourceNotFoundError and queries nothing when the survey does not exist", async () => {
    vi.mocked(getSurvey).mockResolvedValueOnce(null);

    await expect(getResponseFilteringValues("survey-missing")).rejects.toThrow(ResourceNotFoundError);
    expect(getSurveyFilteringValues).not.toHaveBeenCalled();
  });

  test("maps Prisma errors to DatabaseError", async () => {
    vi.mocked(getSurveyFilteringValues).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("boom", { code: "P2010", clientVersion: "test" })
    );

    await expect(getResponseFilteringValues("survey-123")).rejects.toThrow(DatabaseError);
  });
});
