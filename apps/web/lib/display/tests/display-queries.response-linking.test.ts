import { mockDisplayId, mockSurveyId } from "./__mocks__/data.mock";
import { prisma } from "@/lib/__mocks__/database";
import { describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { logger } from "@formbricks/logger";
import { DatabaseError, InvalidInputError } from "@formbricks/types/errors";
import {
  assertDisplayOwnership,
  getDisplayForResponseValidation,
  isDisplayLinkableToNewResponse,
} from "../service";

const mockContactId = "clqnj99r9000008lebgf8734j";
const mockWorkspaceId = "clqkr8dlv000308jybb08evgz";
const mockResponseId = "clqnfg59i000208i426pb4wcv";

const mockDisplayRecord = {
  surveyId: mockSurveyId,
  contactId: null as string | null,
  response: null as { id: string } | null,
  survey: { workspaceId: mockWorkspaceId },
};

describe("getDisplayForResponseValidation", () => {
  test("returns null when display is not found", async () => {
    vi.mocked(prisma.display.findUnique).mockResolvedValue(null);
    const result = await getDisplayForResponseValidation(mockDisplayId);
    expect(result).toBeNull();
  });

  test("returns mapped shape when display is found", async () => {
    vi.mocked(prisma.display.findUnique).mockResolvedValue({
      ...mockDisplayRecord,
      contactId: mockContactId,
      response: { id: mockResponseId },
    } as unknown as Awaited<ReturnType<typeof prisma.display.findUnique>>);
    const result = await getDisplayForResponseValidation(mockDisplayId);
    expect(result).toEqual({
      surveyId: mockSurveyId,
      workspaceId: mockWorkspaceId,
      responseId: mockResponseId,
      contactId: mockContactId,
    });
  });

  test("throws DatabaseError on PrismaClientKnownRequestError", async () => {
    vi.mocked(prisma.display.findUnique).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Mock error", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      })
    );
    await expect(getDisplayForResponseValidation(mockDisplayId)).rejects.toThrow(DatabaseError);
  });
});

describe("assertDisplayOwnership", () => {
  test("throws InvalidInputError when display is not found", async () => {
    vi.mocked(prisma.display.findUnique).mockResolvedValue(null);
    await expect(assertDisplayOwnership(mockDisplayId, mockWorkspaceId, mockSurveyId, null)).rejects.toThrow(
      InvalidInputError
    );
  });

  test("throws InvalidInputError when workspaceId does not match", async () => {
    vi.mocked(prisma.display.findUnique, { partial: true, deep: true }).mockResolvedValue(mockDisplayRecord);
    await expect(
      assertDisplayOwnership(mockDisplayId, "wrong-workspace", mockSurveyId, null)
    ).rejects.toThrow(InvalidInputError);
  });

  test("throws InvalidInputError when surveyId does not match", async () => {
    vi.mocked(prisma.display.findUnique, { partial: true, deep: true }).mockResolvedValue(mockDisplayRecord);
    await expect(
      assertDisplayOwnership(mockDisplayId, mockWorkspaceId, "wrong-survey", null)
    ).rejects.toThrow(InvalidInputError);
  });

  test("throws InvalidInputError when display is already linked to a response", async () => {
    vi.mocked(prisma.display.findUnique).mockResolvedValue({
      ...mockDisplayRecord,
      response: { id: mockResponseId },
    } as unknown as Awaited<ReturnType<typeof prisma.display.findUnique>>);
    await expect(assertDisplayOwnership(mockDisplayId, mockWorkspaceId, mockSurveyId, null)).rejects.toThrow(
      InvalidInputError
    );
  });

  test("throws InvalidInputError when contactId does not match", async () => {
    vi.mocked(prisma.display.findUnique, { partial: true, deep: true }).mockResolvedValue({
      ...mockDisplayRecord,
      contactId: "contact-a",
    });
    await expect(
      assertDisplayOwnership(mockDisplayId, mockWorkspaceId, mockSurveyId, "contact-b")
    ).rejects.toThrow(InvalidInputError);
  });

  // ENG-2240: the public client-response routes echo this error's message, so every rejection must
  // read the same. Rejection-only tests above pass with the oracle intact.
  test("rejects every ownership failure with the same message, so the wire response can't tell them apart", async () => {
    const rejectionFor = async (
      record: typeof mockDisplayRecord | null,
      args: [workspaceId: string, surveyId: string, contactId: string | null]
    ): Promise<Error> => {
      vi.mocked(prisma.display.findUnique, { partial: true, deep: true }).mockResolvedValueOnce(record);
      return assertDisplayOwnership(mockDisplayId, ...args).then(
        () => {
          throw new Error("expected a rejection");
        },
        (error: Error) => error
      );
    };

    const missing = await rejectionFor(null, [mockWorkspaceId, mockSurveyId, null]);
    const otherWorkspace = await rejectionFor(mockDisplayRecord, ["wrong-workspace", mockSurveyId, null]);
    const otherSurvey = await rejectionFor(mockDisplayRecord, [mockWorkspaceId, "wrong-survey", null]);
    const claimed = await rejectionFor({ ...mockDisplayRecord, response: { id: mockResponseId } }, [
      mockWorkspaceId,
      mockSurveyId,
      null,
    ]);
    const otherContact = await rejectionFor({ ...mockDisplayRecord, contactId: "contact-a" }, [
      mockWorkspaceId,
      mockSurveyId,
      "contact-b",
    ]);

    for (const rejection of [otherWorkspace, otherSurvey, claimed, otherContact]) {
      expect(rejection).toBeInstanceOf(InvalidInputError);
      expect(rejection.message).toBe(missing.message);
    }
    expect(missing.message).not.toContain(mockDisplayId);
  });

  // A displayId that isn't a cuid2 fails validation before the lookup. It must read like any other
  // unusable display, not as "Validation failed" (v1) or an unmapped 500 (v2).
  test("rejects a malformed displayId with the same message, without querying", async () => {
    vi.mocked(prisma.display.findUnique).mockClear();
    vi.mocked(prisma.display.findUnique, { partial: true, deep: true }).mockResolvedValueOnce(null);
    const missing = await assertDisplayOwnership(mockDisplayId, mockWorkspaceId, mockSurveyId, null).catch(
      (error: Error) => error
    );
    vi.mocked(prisma.display.findUnique).mockClear();

    const malformed = await assertDisplayOwnership("Not A Cuid!", mockWorkspaceId, mockSurveyId, null).catch(
      (error: Error) => error
    );

    expect(malformed).toBeInstanceOf(InvalidInputError);
    expect((malformed as Error).message).toBe((missing as Error).message);
    expect(prisma.display.findUnique).not.toHaveBeenCalled();
  });

  test("logs at most 64 characters of the client-supplied displayId", async () => {
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    const oversized = "a".repeat(10_000);
    vi.mocked(prisma.display.findUnique, { partial: true, deep: true }).mockResolvedValueOnce(null);

    await expect(assertDisplayOwnership(oversized, mockWorkspaceId, mockSurveyId, null)).rejects.toThrow(
      InvalidInputError
    );

    const [fields] = warn.mock.calls[0] as unknown as [{ displayId: string }, string];
    expect(fields.displayId).toHaveLength(64);
    warn.mockRestore();
  });

  test("resolves without error when all ownership checks pass", async () => {
    vi.mocked(prisma.display.findUnique, { partial: true, deep: true }).mockResolvedValue({
      ...mockDisplayRecord,
      contactId: mockContactId,
    });
    await expect(
      assertDisplayOwnership(mockDisplayId, mockWorkspaceId, mockSurveyId, mockContactId)
    ).resolves.toBeUndefined();
  });
});

describe("isDisplayLinkableToNewResponse", () => {
  const asRow = (row: typeof mockDisplayRecord | null) =>
    row as unknown as Awaited<ReturnType<typeof prisma.display.findUnique>>;

  test("is true for an unclaimed display of the survey, read through the shared validation query", async () => {
    vi.mocked(prisma.display.findUnique).mockResolvedValue(asRow(mockDisplayRecord));
    await expect(isDisplayLinkableToNewResponse(mockDisplayId, mockSurveyId)).resolves.toBe(true);
    expect(prisma.display.findUnique).toHaveBeenCalledWith({
      where: { id: mockDisplayId },
      select: {
        surveyId: true,
        contactId: true,
        response: { select: { id: true } },
        survey: { select: { workspaceId: true } },
      },
    });
  });

  // One `false` for all of them, so callers cannot turn this into a display-id existence oracle.
  test.each([
    ["belongs to another survey", { ...mockDisplayRecord, surveyId: "clqkr8dlv000308jybb08evgs" }],
    ["is already linked to a response", { ...mockDisplayRecord, response: { id: mockResponseId } }],
    ["does not exist", null],
  ])("is false for a display that %s", async (_label, row) => {
    vi.mocked(prisma.display.findUnique).mockResolvedValue(asRow(row));
    await expect(isDisplayLinkableToNewResponse(mockDisplayId, mockSurveyId)).resolves.toBe(false);
  });

  test("is false for a malformed id, without querying", async () => {
    await expect(isDisplayLinkableToNewResponse("not a cuid", mockSurveyId)).resolves.toBe(false);
    expect(prisma.display.findUnique).not.toHaveBeenCalled();
  });

  test("rethrows a database failure", async () => {
    vi.mocked(prisma.display.findUnique).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Mock error", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      })
    );
    await expect(isDisplayLinkableToNewResponse(mockDisplayId, mockSurveyId)).rejects.toThrow(DatabaseError);
  });

  test("reads through the transaction client when given one", async () => {
    const tx = { display: { findUnique: vi.fn().mockResolvedValue(mockDisplayRecord) } };
    await expect(
      isDisplayLinkableToNewResponse(mockDisplayId, mockSurveyId, tx as unknown as Prisma.TransactionClient)
    ).resolves.toBe(true);
    expect(tx.display.findUnique).toHaveBeenCalledTimes(1);
    expect(prisma.display.findUnique).not.toHaveBeenCalled();
  });
});
