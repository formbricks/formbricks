import {
  getMockUpdateResponseInput,
  mockContact,
  mockContactId,
  mockDisplay,
  mockResponse,
  mockResponseData,
  mockResponseWithQuotas,
  mockSingleUseId,
  mockSurveyId,
  mockSurveySummaryOutput,
  mockTags,
  mockWorkspaceId,
} from "./__mocks__/data.mock";
import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { DatabaseError, ResourceNotFoundError, ValidationError } from "@formbricks/types/errors";
import { TResponse } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { TTag } from "@formbricks/types/tags";
import { getSurveySummary } from "@/app/(app)/workspaces/[workspaceId]/surveys/[surveyId]/(analysis)/summary/lib/surveySummary";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";
import { testInputValidation } from "@/vitestSetup";
import {
  mockContactAttributeKey,
  mockOrganizationOutput,
  mockSurveyOutput,
} from "../../survey/__mock__/survey.mock";
import { getResponses } from "../response-reads";
import {
  deleteResponse,
  getResponse,
  getResponseBySingleUseId,
  getResponseCountByContactId,
  getResponseCountBySurveyId,
  getResponseWithQuotas,
  getResponsesByContactId,
  getResponsesByWorkspaceId,
  responseSelection,
  updateResponse,
} from "../service";
import { openStandardExport } from "../standard-export";

vi.mock("@/modules/email/lib/email-audit-maintenance", () => ({
  requestEmailAuditErasureRequired: vi.fn().mockResolvedValue(undefined),
}));

const expectedResponseWithoutPerson: TResponse = {
  ...mockResponse,
  contact: null,
  tags: mockTags.map((tagPrisma: { tag: TTag }) => tagPrisma.tag),
};

const mockOrganizationBillingRecord = {
  stripeCustomerId: mockOrganizationOutput.billing.stripeCustomerId,
  limits: mockOrganizationOutput.billing.limits,
  usageCycleAnchor: mockOrganizationOutput.billing.usageCycleAnchor,
  stripe: null,
};

beforeEach(() => {
  // @ts-expect-error -- the Prisma client is mocked, so its methods carry no mock typings
  prisma.response.create.mockImplementation(async (args) => {
    if (args.data.contact && args.data.contact.connect) {
      return {
        ...mockResponse,
        contact: mockContact,
      };
    }

    return mockResponse;
  });

  // mocking the person findFirst call as it is used in the transformPrismaPerson function
  prisma.contact.findFirst.mockResolvedValue(mockContact);

  prisma.response.findUnique.mockResolvedValue(mockResponse);

  // @ts-expect-error -- the Prisma client is mocked, so its methods carry no mock typings
  prisma.response.update.mockImplementation(async (args) => {
    if (args.data.finished === true) {
      return {
        ...mockResponse,
        finished: true,
        data: mockResponseData,
      };
    }

    return {
      ...mockResponse,
      finished: false,
      data: mockResponseData,
    };
  });

  prisma.response.findMany.mockResolvedValue([mockResponse]);
  prisma.response.delete.mockResolvedValue(mockResponse);

  vi.mocked(prisma.display.delete, { partial: true }).mockResolvedValue(mockDisplay);

  prisma.response.count.mockResolvedValue(1);

  prisma.organization.findFirst.mockResolvedValue(
    mockOrganizationOutput as unknown as Awaited<ReturnType<typeof prisma.organization.findFirst>>
  );
  prisma.organization.findUnique.mockResolvedValue(
    mockOrganizationOutput as unknown as Awaited<ReturnType<typeof prisma.organization.findUnique>>
  );
  vi.mocked(prisma.organizationBilling.findUnique, { partial: true }).mockResolvedValue(
    mockOrganizationBillingRecord
  );
  prisma.workspace.findMany.mockResolvedValue([]);
  vi.mocked(prisma.workspace.findUnique, { partial: true }).mockResolvedValue({
    organizationId: mockOrganizationOutput.id,
  });
  // @ts-expect-error -- the Prisma client is mocked, so its methods carry no mock typings
  prisma.response.aggregate.mockResolvedValue({ _count: { id: 1 } });
});

describe("Tests for getResponsesBySingleUseId", () => {
  describe("Happy Path", () => {
    test("Retrieves responses linked to a specific single-use ID", async () => {
      const responses = await getResponseBySingleUseId(mockSurveyId, mockSingleUseId);
      expect(responses).toEqual(expectedResponseWithoutPerson);
    });
  });

  describe("Sad Path", () => {
    testInputValidation(getResponseBySingleUseId, "123#", "123#");

    test("Throws DatabaseError on PrismaClientKnownRequestError occurrence", async () => {
      const mockErrorMessage = "Mock error message";
      const errToThrow = new Prisma.PrismaClientKnownRequestError(mockErrorMessage, {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });

      prisma.response.findUnique.mockRejectedValue(errToThrow);

      await expect(getResponseBySingleUseId(mockSurveyId, mockSingleUseId)).rejects.toThrow(DatabaseError);
    });

    test("Throws a generic Error for other exceptions", async () => {
      const mockErrorMessage = "Mock error message";
      prisma.response.findUnique.mockRejectedValue(new Error(mockErrorMessage));

      await expect(getResponseBySingleUseId(mockSurveyId, mockSingleUseId)).rejects.toThrow(Error);
    });
  });
});

describe("Tests for getResponse service", () => {
  describe("Happy Path", () => {
    test("Retrieves a specific response by its ID", async () => {
      const response = await getResponse(mockResponse.id);
      expect(response).toEqual(expectedResponseWithoutPerson);
    });
  });

  describe("Sad Path", () => {
    testInputValidation(getResponse, "123#");

    test("Throws ResourceNotFoundError if no response is found", async () => {
      prisma.response.findUnique.mockResolvedValue(null);
      const response = await getResponse(mockResponse.id);
      expect(response).toBeNull();
    });

    test("Throws DatabaseError on PrismaClientKnownRequestError", async () => {
      const mockErrorMessage = "Mock error message";
      const errToThrow = new Prisma.PrismaClientKnownRequestError(mockErrorMessage, {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });

      prisma.response.findUnique.mockRejectedValue(errToThrow);

      await expect(getResponse(mockResponse.id)).rejects.toThrow(DatabaseError);
    });

    test("Throws a generic Error for other unexpected issues", async () => {
      const mockErrorMessage = "Mock error message";
      prisma.response.findUnique.mockRejectedValue(new Error(mockErrorMessage));

      await expect(getResponse(mockResponse.id)).rejects.toThrow(Error);
    });
  });
});

describe("Tests for getResponseWithQuotas service", () => {
  describe("Happy Path", () => {
    test("Returns the response with screened-in quotas", async () => {
      prisma.response.findUnique.mockResolvedValue(mockResponseWithQuotas);

      const result = await getResponseWithQuotas(mockResponseWithQuotas.id);

      expect(result).toEqual({
        ...expectedResponseWithoutPerson,
        quotas: mockResponseWithQuotas.quotaLinks.map(
          (ql: { quota: { id: string; name: string } }) => ql.quota
        ),
      });
    });

    test("Returns an empty quotas array when no quotaLinks are screened in", async () => {
      prisma.response.findUnique.mockResolvedValue({ ...mockResponse, quotaLinks: [] } as Awaited<
        ReturnType<typeof prisma.response.findUnique>
      >);

      const result = await getResponseWithQuotas(mockResponse.id);

      expect(result).toEqual({ ...expectedResponseWithoutPerson, quotas: [] });
    });

    test("Selects only screened-in quotaLinks", async () => {
      prisma.response.findUnique.mockResolvedValue({ ...mockResponse, quotaLinks: [] } as Awaited<
        ReturnType<typeof prisma.response.findUnique>
      >);

      await getResponseWithQuotas(mockResponse.id);

      const findUniqueCall = prisma.response.findUnique.mock.calls.at(-1)?.[0];
      expect(findUniqueCall?.select?.quotaLinks).toEqual({
        where: { status: "screenedIn" },
        include: { quota: { select: { id: true, name: true } } },
      });
    });
  });

  describe("Sad Path", () => {
    testInputValidation(getResponseWithQuotas, "123#");

    test("Returns null when no response is found", async () => {
      prisma.response.findUnique.mockResolvedValue(null);

      const result = await getResponseWithQuotas(mockResponse.id);
      expect(result).toBeNull();
    });

    test("Throws DatabaseError on PrismaClientKnownRequestError", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });
      prisma.response.findUnique.mockRejectedValue(errToThrow);

      await expect(getResponseWithQuotas(mockResponse.id)).rejects.toThrow(DatabaseError);
    });

    test("Rethrows generic errors", async () => {
      prisma.response.findUnique.mockRejectedValue(new Error("boom"));

      await expect(getResponseWithQuotas(mockResponse.id)).rejects.toThrow("boom");
    });
  });
});

describe("Tests for getSurveySummary service", () => {
  describe("Happy Path", () => {
    test("Returns a summary of the survey responses", async () => {
      prisma.survey.findUnique.mockResolvedValue(mockSurveyOutput);
      prisma.response.findMany.mockResolvedValue([mockResponse]);
      prisma.contactAttributeKey.findMany.mockResolvedValueOnce([mockContactAttributeKey]);
      prisma.surveyQuota.findMany.mockResolvedValue([]);

      const summary = await getSurveySummary(mockSurveyId);
      expect(summary).toEqual(mockSurveySummaryOutput);
    });
  });

  describe("Sad Path", () => {
    testInputValidation(getSurveySummary, 1);

    test("Throws DatabaseError on PrismaClientKnownRequestError", async () => {
      const mockErrorMessage = "Mock error message";
      const errToThrow = new Prisma.PrismaClientKnownRequestError(mockErrorMessage, {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });

      prisma.survey.findUnique.mockResolvedValue(mockSurveyOutput);
      prisma.response.findMany.mockRejectedValue(errToThrow);
      prisma.contactAttributeKey.findMany.mockResolvedValueOnce([mockContactAttributeKey]);

      await expect(getSurveySummary(mockSurveyId)).rejects.toThrow(DatabaseError);
    });

    test("Throws a generic Error for unexpected problems", async () => {
      const mockErrorMessage = "Mock error message";

      prisma.survey.findUnique.mockResolvedValue(mockSurveyOutput);
      prisma.response.findMany.mockRejectedValue(new Error(mockErrorMessage));
      prisma.contactAttributeKey.findMany.mockResolvedValueOnce([mockContactAttributeKey]);

      await expect(getSurveySummary(mockSurveyId)).rejects.toThrow(Error);
    });
  });
});

describe("Tests for openStandardExport", () => {
  // The survey read by the id the export was opened with.
  const exportedSurvey = { ...mockSurveyOutput, id: mockSurveyId };

  const readRows = async (exported: Awaited<ReturnType<typeof openStandardExport>>) => {
    const rows: Record<string, string | number>[] = [];
    for await (const batch of exported.rows()) rows.push(...batch);
    return rows;
  };

  describe("Happy Path", () => {
    test("Opens the export of a survey with its header row, its response count and its rows", async () => {
      prisma.survey.findUnique.mockResolvedValue(exportedSurvey);
      prisma.response.count.mockResolvedValue(1);
      prisma.response.findMany.mockResolvedValue([mockResponseWithQuotas]);
      prisma.surveyQuota.findMany.mockResolvedValue([]);

      const exported = await openStandardExport({ surveyId: mockSurveyId });

      expect(exported.responseCount).toBe(1);
      expect(exported.headers).toContain("Response ID");
      const rows = await readRows(exported);
      expect(rows).toHaveLength(1);
      expect(rows[0]["Response ID"]).toBe(mockResponseWithQuotas.id);
    });

    test("Reads the survey once, not again for each batch of rows", async () => {
      prisma.survey.findUnique.mockResolvedValue(exportedSurvey);
      prisma.response.count.mockResolvedValue(1);
      prisma.response.findMany.mockResolvedValue([mockResponseWithQuotas]);
      prisma.surveyQuota.findMany.mockResolvedValue([]);

      const rows = await readRows(await openStandardExport({ surveyId: mockSurveyId }));

      expect(rows).toHaveLength(1);
      expect(prisma.survey.findUnique).toHaveBeenCalledOnce();
    });

    test("Leaves the switched-off Include columns out of the header row", async () => {
      prisma.survey.findUnique.mockResolvedValue(exportedSurvey);
      prisma.response.count.mockResolvedValue(1);
      prisma.response.findMany.mockResolvedValue([mockResponseWithQuotas]);

      const exported = await openStandardExport({ surveyId: mockSurveyId, excludedColumns: ["tags"] });

      expect(exported.headers).not.toContain("Tags");
      expect(exported.headers).toContain("Response ID");
    });
  });

  describe("Sad Path", () => {
    test("Refuses an id that is not a survey id", async () => {
      await expect(openStandardExport({ surveyId: "123#" })).rejects.toThrow(ValidationError);
    });

    test("Throws DatabaseError on PrismaClientKnownRequestError, when the contact attribute pass fails", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });
      prisma.survey.findUnique.mockResolvedValue(exportedSurvey);
      prisma.response.count.mockResolvedValue(1);
      prisma.response.findMany.mockRejectedValue(errToThrow);

      await expect(openStandardExport({ surveyId: mockSurveyId })).rejects.toThrow(DatabaseError);
    });

    test("Throws DatabaseError on PrismaClientKnownRequestError, when the count fails", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });
      prisma.survey.findUnique.mockResolvedValue(exportedSurvey);
      prisma.response.count.mockRejectedValue(errToThrow);

      await expect(openStandardExport({ surveyId: mockSurveyId })).rejects.toThrow(DatabaseError);
    });

    test("Throws DatabaseError when reading the rows fails part way", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error message", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });
      prisma.survey.findUnique.mockResolvedValue(exportedSurvey);
      prisma.response.count.mockResolvedValue(1);
      // The responses dated ahead of now are asked for first, then the contact attributes; the rows come after.
      prisma.response.findMany
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([mockResponseWithQuotas])
        .mockRejectedValueOnce(errToThrow);

      const exported = await openStandardExport({ surveyId: mockSurveyId });

      await expect(readRows(exported)).rejects.toThrow(DatabaseError);
    });

    test("Throws a generic Error for unexpected problems", async () => {
      // error from getSurvey
      prisma.survey.findUnique.mockRejectedValue(new Error("Mock error message"));

      await expect(openStandardExport({ surveyId: mockSurveyId })).rejects.toThrow(Error);
    });
  });
});

describe("Tests for getResponses", () => {
  test("refuses a survey passed in for another survey's responses", async () => {
    await expect(
      getResponses(mockSurveyId, 10, 0, undefined, undefined, {
        survey: { ...mockSurveyOutput, id: "clotherSurvey00000000000" } as unknown as TSurvey,
      })
    ).rejects.toThrow("not the one whose responses are read");
    expect(prisma.response.findMany).not.toHaveBeenCalled();
  });
});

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
    (prisma.$transaction as unknown as ReturnType<typeof vi.fn>) = vi.fn(
      async (cb: (tx: MockTx) => Promise<unknown>) => cb(mockTx)
    );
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

// ENG-2290: a contact id alone is not a tenant boundary. The contact detail page is reached through
// a workspace id in the URL, so the responses it loads must be filtered through the workspace of the
// contact they belong to — otherwise an authorized workspace id paired with a foreign contact id
// reads that contact's answers.
const firstPage = { take: 26, order: "desc" as const, after: null };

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
