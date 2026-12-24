import {
  getMockUpdateResponseInput,
  mockContactId,
  mockResponse,
  mockResponseData,
  mockResponseWithQuotas,
  mockSurveyId,
  mockWorkspaceId,
} from "./__mocks__/data.mock";
import { expectedResponseWithoutPerson } from "./__mocks__/response-setup";
import { prisma } from "@/lib/__mocks__/database";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { testInputValidation } from "@/vitestSetup";
import { mockSurveyOutput } from "../../survey/__mock__/survey.mock";
import {
  deleteResponse,
  getResponseCountByContactId,
  getResponseCountBySurveyId,
  getResponsesByContactId,
  getResponsesByWorkspaceId,
  responseSelection,
  updateResponse,
} from "../service";

// ENG-2290: a contact id alone is not a tenant boundary. The contact detail page is reached through
// a workspace id in the URL, so the responses it loads must be filtered through the workspace of the
// contact they belong to — otherwise an authorized workspace id paired with a foreign contact id
// reads that contact's answers.
const firstPage = { take: 26, order: "desc" as const, after: null };

describe("Tests for getResponsesByWorkspaceId", () => {
  describe("Happy Path", () => {
    test("Obtains all responses associated with a specific workspace ID", async () => {
      const responses = await getResponsesByWorkspaceId(mockWorkspaceId);
      expect(responses).toEqual([expectedResponseWithoutPerson]);
    });
  });

  describe("Sad Path", () => {
    testInputValidation(getResponsesByWorkspaceId, "123#");

    test("Throws DatabaseError on PrismaClientKnownRequestError", async () => {
      const mockErrorMessage = "Mock error message";
      const errToThrow = new Prisma.PrismaClientKnownRequestError(mockErrorMessage, {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });

      prisma.response.findMany.mockRejectedValue(errToThrow);

      await expect(getResponsesByWorkspaceId(mockWorkspaceId)).rejects.toThrow(DatabaseError);
    });

    test("Throws a generic Error for any other unhandled exceptions", async () => {
      const mockErrorMessage = "Mock error message";
      prisma.response.findMany.mockRejectedValue(new Error(mockErrorMessage));

      await expect(getResponsesByWorkspaceId(mockWorkspaceId)).rejects.toThrow(Error);
    });
  });
});

describe("Tests for updateResponse Service", () => {
  describe("Happy Path", () => {
    test("Updates a response (finished = true)", async () => {
      const response = await updateResponse(mockResponse.id, getMockUpdateResponseInput(true));
      expect(response).toEqual({
        ...expectedResponseWithoutPerson,
        data: mockResponseData,
      });
    });

    test("Updates a response (finished = false)", async () => {
      const response = await updateResponse(mockResponse.id, getMockUpdateResponseInput(false));
      expect(response).toEqual({
        ...expectedResponseWithoutPerson,
        finished: false,
        data: mockResponseData,
      });
    });
  });

  describe("Sad Path", () => {
    testInputValidation(updateResponse, "123#", {});

    test("Throws ResourceNotFoundError if no response is found", async () => {
      prisma.response.findUnique.mockResolvedValue(null);
      await expect(updateResponse(mockResponse.id, getMockUpdateResponseInput())).rejects.toThrow(
        ResourceNotFoundError
      );
    });

    test("Throws DatabaseError on PrismaClientKnownRequestError", async () => {
      const mockErrorMessage = "Mock error message";
      const errToThrow = new Prisma.PrismaClientKnownRequestError(mockErrorMessage, {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });

      prisma.response.update.mockRejectedValue(errToThrow);

      await expect(updateResponse(mockResponse.id, getMockUpdateResponseInput())).rejects.toThrow(
        DatabaseError
      );
    });

    test("Throws a generic Error for other unexpected issues", async () => {
      const mockErrorMessage = "Mock error message";
      prisma.response.update.mockRejectedValue(new Error(mockErrorMessage));

      await expect(updateResponse(mockResponse.id, getMockUpdateResponseInput())).rejects.toThrow(Error);
    });
  });
});

describe("Tests for deleteResponse service", () => {
  type MockTx = {
    response: {
      delete: ReturnType<typeof vi.fn>;
    };
    survey: {
      findUnique: ReturnType<typeof vi.fn>;
    };
  };

  let mockTx: MockTx;

  beforeEach(() => {
    vi.clearAllMocks();
    mockTx = {
      response: {
        delete: vi.fn(),
      },
      survey: {
        findUnique: vi.fn().mockResolvedValue(null),
      },
    };
    mockedPrisma(prisma).$transaction.mockImplementation(async (cb) => cb(mockTx));
  });

  describe("Happy Path", () => {
    test("Successfully deletes a response based on its ID", async () => {
      vi.mocked(mockTx.response.delete).mockResolvedValue({
        ...mockResponse,
        quotaLinks: mockResponseWithQuotas.quotaLinks,
      });
      const response = await deleteResponse(mockResponse.id);
      expect(requestEmailAuditErasureRequired).toHaveBeenCalledWith({ responseId: mockResponse.id }, mockTx);
      expect(mockTx.response.delete).toHaveBeenCalledWith({
        where: { id: mockResponse.id },
        select: {
          ...responseSelection,
          quotaLinks: {
            where: { status: "screenedIn" },
            include: {
              quota: {
                select: {
                  id: true,
                },
              },
            },
          },
        },
      });
      expect(response).toEqual(expectedResponseWithoutPerson);
    });
  });

  describe("Sad Path", () => {
    testInputValidation(deleteResponse, "123#");

    test("Throws DatabaseError on PrismaClientKnownRequestError", async () => {
      const mockErrorMessage = "Mock error message";
      const errToThrow = new Prisma.PrismaClientKnownRequestError(mockErrorMessage, {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });

      mockTx.response.delete.mockRejectedValue(errToThrow);

      await expect(deleteResponse(mockResponse.id)).rejects.toThrow(DatabaseError);
    });

    test("Throws a generic Error for any unhandled exception during deletion", async () => {
      const mockErrorMessage = "Mock error message";
      mockTx.response.delete.mockRejectedValue(new Error(mockErrorMessage));

      await expect(deleteResponse(mockResponse.id)).rejects.toThrow(Error);
    });
  });
});

describe("Tests for getResponseCountBySurveyId service", () => {
  describe("Happy Path", () => {
    test("Counts the total number of responses for a given survey ID", async () => {
      prisma.survey.findUnique.mockResolvedValue(mockSurveyOutput);

      const count = await getResponseCountBySurveyId(mockSurveyId);
      expect(count).toEqual(1);
    });

    test("Returns zero count when there are no responses for a given survey ID", async () => {
      prisma.response.count.mockResolvedValue(0);
      const count = await getResponseCountBySurveyId(mockSurveyId);
      expect(count).toEqual(0);
    });
  });

  describe("Sad Path", () => {
    testInputValidation(getResponseCountBySurveyId, "123#");

    test("Throws a generic Error for other unexpected issues", async () => {
      const mockErrorMessage = "Mock error message";
      prisma.response.count.mockRejectedValue(new Error(mockErrorMessage));
      prisma.survey.findUnique.mockResolvedValue(mockSurveyOutput);

      await expect(getResponseCountBySurveyId(mockSurveyId)).rejects.toThrow(Error);
    });
  });
});

describe("getResponsesByContactId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // A shared directory shares its contacts, not their responses: workspace B's reader must not see the
  // contact's responses to workspace A's surveys.
  test("scopes the query to the workspace's directory and to the workspace's surveys", async () => {
    prisma.response.findMany.mockResolvedValue([]);

    await getResponsesByContactId(mockContactId, mockWorkspaceId, {}, firstPage);

    expect(prisma.response.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          contactId: mockContactId,
          contact: { directory: { workspaces: { some: { id: mockWorkspaceId } } } },
          survey: { workspaceId: mockWorkspaceId },
        },
      })
    );
  });

  test("reads the not-shown record, so the contact page's cards don't show not-shown questions as skipped", async () => {
    prisma.response.findMany.mockResolvedValue([]);

    await getResponsesByContactId(mockContactId, mockWorkspaceId, {}, firstPage);

    expect(prisma.response.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ select: expect.objectContaining({ notShown: true }) })
    );
  });

  // ENG-7962: the contact page reads one page of responses, never all of them.
  test("reads one page after the cursor, inside the contact's workspace scope", async () => {
    prisma.response.findMany.mockResolvedValue([]);
    const visibleSurveyWhere = { createdBy: "user-1" };
    const after = { createdAt: new Date("2026-12-01T10:00:00.000Z"), id: mockResponse.id };

    await getResponsesByContactId(mockContactId, mockWorkspaceId, visibleSurveyWhere, {
      take: 26,
      order: "desc",
      after,
    });

    expect(prisma.response.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          AND: [
            {
              contactId: mockContactId,
              contact: { directory: { workspaces: { some: { id: mockWorkspaceId } } } },
              survey: { AND: [{ workspaceId: mockWorkspaceId }, visibleSurveyWhere] },
            },
            {
              createdAt: { lte: after.createdAt },
              OR: [{ createdAt: { lt: after.createdAt } }, { id: { lt: after.id } }],
            },
          ],
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 26,
      })
    );
  });

  testInputValidation(getResponsesByContactId, "123#", mockWorkspaceId, {}, firstPage);
});

// ENG-7963: the contact page's attributes section shows how many responses the contact has. It counts
// them instead of loading them, through the same filter as the list, so the two numbers can't drift.
describe("getResponseCountByContactId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("counts with the list's workspace, directory and survey-visibility filter", async () => {
    prisma.response.count.mockResolvedValue(3);
    prisma.response.findMany.mockResolvedValue([]);
    const visibleSurveyWhere = { createdBy: "user-1" };

    await expect(
      getResponseCountByContactId(mockContactId, mockWorkspaceId, visibleSurveyWhere)
    ).resolves.toBe(3);
    await getResponsesByContactId(mockContactId, mockWorkspaceId, visibleSurveyWhere, firstPage);

    // A response on a survey the viewer can't see fails `visibleSurveyWhere`, so it is not counted.
    const expectedWhere = {
      contactId: mockContactId,
      contact: { directory: { workspaces: { some: { id: mockWorkspaceId } } } },
      survey: { AND: [{ workspaceId: mockWorkspaceId }, visibleSurveyWhere] },
    };
    expect(prisma.response.count).toHaveBeenCalledWith({ where: expectedWhere });
    expect(prisma.response.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expectedWhere }));
  });

  test("throws DatabaseError on PrismaClientKnownRequestError", async () => {
    prisma.response.count.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Mock error", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      })
    );

    await expect(getResponseCountByContactId(mockContactId, mockWorkspaceId, {})).rejects.toThrow(
      DatabaseError
    );
  });

  testInputValidation(getResponseCountByContactId, "123#", mockWorkspaceId, {});
});
