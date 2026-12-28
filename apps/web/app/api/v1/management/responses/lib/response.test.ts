import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma, Response as ResponsePrisma } from "@formbricks/database/prisma";
import { logger } from "@formbricks/logger";
import { DatabaseError, ResourceNotFoundError } from "@formbricks/types/errors";
import { TResponse, TResponseInput } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { handleApiError } from "@/app/lib/api/handle-api-error";
import { getResponseContact } from "@/lib/response/service";
import { calculateTtcTotal } from "@/lib/response/utils";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import { loggableError } from "@/lib/utils/loggable-error";
import { validateInputs } from "@/lib/utils/validate";
import {
  evaluateResponseQuotas,
  loadQuotaEvaluationContext,
} from "@/modules/ee/quotas/lib/evaluation-service";
import { getContactByUserId } from "./contact";
import {
  createResponse,
  createResponseWithQuotaEvaluation,
  getQuestionCodesBySurveyId,
  getResponsesByWorkspaceIds,
  resolveCreateResponseContext,
} from "./response";

// Mock Data
const workspaceId = "test-workspace-id";
const mockUserId = "test-user-id";
const surveyId = "test-survey-id";
// A real cuid2: the display lookup validates the id before it queries.
const displayId = "cgt5e6dw1vsf1bv2ki5gj845";
const responseId = "test-response-id";

const mockOrganization = "test-organization-id";

const mockResponseInput: TResponseInput = {
  workspaceId,
  surveyId,
  displayId,
  finished: true,
  data: { q1: "answer1" },
  meta: { userAgent: { browser: "test-browser" } },
  ttc: { q1: 5 },
  language: "en",
};

const mockResponseInputWithUserId: TResponseInput = {
  ...mockResponseInput,
  userId: mockUserId,
};

// Prisma response structure (simplified)
const mockResponsePrisma = {
  id: responseId,
  createdAt: new Date(),
  updatedAt: new Date(),
  surveyId,
  finished: true,
  endingId: null,
  data: { q1: "answer1" },
  meta: { userAgent: { browser: "test-browser" } },
  ttc: { q1: 5, total: 10 }, // Assume calculateTtcTotal adds 'total'
  variables: {},
  contactAttributes: {},
  singleUseId: null,
  language: "en",
  displayId,
  contact: null, // Prisma relation
  tags: [], // Prisma relation
} as unknown as ResponsePrisma & { contact: unknown; tags: unknown[] }; // Adjust type as needed

const mockResponse: TResponse = {
  id: responseId,
  createdAt: mockResponsePrisma.createdAt,
  updatedAt: mockResponsePrisma.updatedAt,
  surveyId,
  finished: true,
  endingId: null,
  data: { q1: "answer1" },
  meta: { userAgent: { browser: "test-browser" } },
  ttc: { q1: 5, total: 10 },
  variables: {},
  contactAttributes: {},
  singleUseId: null,
  language: "en",
  displayId,
  contact: null, // Transformed structure
  tags: [], // Transformed structure
};

const mockWorkspaceIds = ["workspace-1", "workspace-2"];
const mockLimit = 10;
const mockOffset = 5;

const mockResponsesPrisma = [mockResponsePrisma, { ...mockResponsePrisma, id: "response-2" }];
const mockTransformedResponses = [mockResponse, { ...mockResponse, id: "response-2" }];

// Mock dependencies
vi.mock("@/lib/constants", () => ({
  IS_FORMBRICKS_CLOUD: true,
  POSTHOG_KEY: undefined,
  ENCRYPTION_KEY: "mock-encryption-key",
  ENTERPRISE_LICENSE_KEY: "mock-enterprise-license-key",
  GITHUB_ID: "mock-github-id",
  GITHUB_SECRET: "test-githubID",
  GOOGLE_CLIENT_ID: "test-google-client-id",
  GOOGLE_CLIENT_SECRET: "test-google-client-secret",
  AZUREAD_CLIENT_ID: "test-azuread-client-id",
  AZUREAD_CLIENT_SECRET: "test-azure",
  AZUREAD_TENANT_ID: "test-azuread-tenant-id",
  OIDC_DISPLAY_NAME: "test-oidc-display-name",
  OIDC_CLIENT_ID: "test-oidc-client-id",
  OIDC_ISSUER: "test-oidc-issuer",
  OIDC_CLIENT_SECRET: "test-oidc-client-secret",
  OIDC_SIGNING_ALGORITHM: "test-oidc-signing-algorithm",
  WEBAPP_URL: "test-webapp-url",
  STRIPE_API_VERSION: "2026-01-28.clover",
  IS_PRODUCTION: false,
  SENTRY_DSN: "mock-sentry-dsn",
  COMMUNITY_WORKSPACE_LIMIT: 1,
  CLOUD_HOBBY_WORKSPACE_LIMIT: 1,
}));
vi.mock("@/lib/utils/helper");
vi.mock("@/lib/response/service");
vi.mock("@/lib/response/utils");
vi.mock("@/lib/utils/validate");
vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    response: {
      create: vi.fn(),
      findMany: vi.fn(),
    },
    survey: {
      findMany: vi.fn(),
    },
  },
}));
vi.mock("@formbricks/logger");
vi.mock("./contact");
vi.mock("@/modules/distributions/lib/response-distribution", () => ({
  connectSurveyLink: vi.fn().mockResolvedValue({}),
}));
vi.mock("@/modules/ee/quotas/lib/evaluation-service", () => ({
  evaluateResponseQuotas: vi.fn(),
  loadQuotaEvaluationContext: vi.fn(),
}));

type MockTx = {
  response: {
    create: ReturnType<typeof vi.fn>;
  };
  display: {
    findUnique: ReturnType<typeof vi.fn>;
  };
};
let mockTx: MockTx;

// The row `getDisplayForResponseValidation` selects.
const displayRow = (overrides: { surveyId?: string; response?: { id: string } | null } = {}) => ({
  surveyId,
  contactId: null,
  response: null,
  survey: { workspaceId },
  ...overrides,
});

describe("Response Lib Tests", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mockTx = {
      response: {
        create: vi.fn(),
      },
      // Default: the display named by the fixtures belongs to the survey under test and is unclaimed.
      display: {
        findUnique: vi.fn().mockResolvedValue(displayRow()),
      },
    };
    vi.mocked(prisma.$transaction).mockImplementation(((cb: (tx: MockTx) => Promise<unknown>) =>
      cb(mockTx)) as never);
  });

  describe("getQuestionCodesBySurveyId", () => {
    test("reads the codes of all the surveys in one query", async () => {
      vi.mocked(prisma.survey.findMany).mockResolvedValue([
        { id: "s1", blocks: [{ id: "b1", elements: [{ id: "el1", type: "nps", code: "nps" }] }] },
        { id: "s2", blocks: [] },
      ] as never);

      const codes = await getQuestionCodesBySurveyId(["s1", "s2"]);

      expect(prisma.survey.findMany).toHaveBeenCalledTimes(1);
      expect(codes.get("s1")).toEqual({ el1: "nps" });
      expect(codes.get("s2")).toEqual({});
    });

    test("reads nothing for no surveys", async () => {
      expect((await getQuestionCodesBySurveyId([])).size).toBe(0);
      expect(prisma.survey.findMany).not.toHaveBeenCalled();
    });
  });

  describe("createResponseWithQuotaEvaluation", () => {
    test("reads the quota definitions, organization and contact before opening the transaction", async () => {
      const quotaContext = { quotas: [], survey: { id: surveyId } } as never;
      const mockContact = { id: "contact1", attributes: { userId: mockUserId } };
      vi.mocked(loadQuotaEvaluationContext).mockResolvedValue(quotaContext);
      vi.mocked(evaluateResponseQuotas).mockResolvedValue({ shouldEndSurvey: false });
      vi.mocked(getOrganizationIdFromWorkspaceId).mockResolvedValue(mockOrganization);
      vi.mocked(getContactByUserId).mockResolvedValue(mockContact);
      vi.mocked(calculateTtcTotal).mockReturnValue({ total: 10 });
      vi.mocked(mockTx.response.create).mockResolvedValue({ ...mockResponsePrisma });

      const response = await createResponseWithQuotaEvaluation(mockResponseInputWithUserId);

      expect(loadQuotaEvaluationContext).toHaveBeenCalledWith(surveyId, undefined);
      // ENG-3285 / ENG-3722: every root-client read happens before the transaction opens, so none of
      // them checks out a second connection while it holds the first.
      const transactionOpenedAt = vi.mocked(prisma.$transaction).mock.invocationCallOrder[0];
      for (const read of [loadQuotaEvaluationContext, getOrganizationIdFromWorkspaceId, getContactByUserId]) {
        expect(vi.mocked(read).mock.invocationCallOrder[0]).toBeLessThan(transactionOpenedAt);
      }
      // The contact read outside still reaches the row written inside.
      expect(mockTx.response.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ contact: { connect: { id: mockContact.id } } }),
        })
      );
      expect(response.contact).toEqual({ id: mockContact.id, userId: mockUserId });
      // Evaluated against the survey of the row written, with the preloaded context.
      expect(evaluateResponseQuotas).toHaveBeenCalledWith(
        expect.objectContaining({ surveyId: mockResponsePrisma.surveyId, quotaContext, tx: mockTx })
      );
    });

    test("hands the survey the route loaded to the quota load, so it isn't read again (ENG-7972)", async () => {
      const loadedSurvey = { id: surveyId } as TSurvey;
      vi.mocked(loadQuotaEvaluationContext).mockResolvedValue(null);
      vi.mocked(evaluateResponseQuotas).mockResolvedValue({ shouldEndSurvey: false });
      vi.mocked(getOrganizationIdFromWorkspaceId).mockResolvedValue(mockOrganization);
      vi.mocked(getContactByUserId).mockResolvedValue({ id: "contact1", attributes: { userId: mockUserId } });
      vi.mocked(calculateTtcTotal).mockReturnValue({ total: 10 });
      vi.mocked(mockTx.response.create).mockResolvedValue({ ...mockResponsePrisma });

      await createResponseWithQuotaEvaluation(mockResponseInputWithUserId, loadedSurvey);

      expect(loadQuotaEvaluationContext).toHaveBeenCalledWith(surveyId, loadedSurvey);
    });
  });

  describe("resolveCreateResponseContext", () => {
    test("resolves the contact by userId when one is given", async () => {
      const mockContact = { id: "contact1", attributes: { userId: mockUserId } };
      vi.mocked(getOrganizationIdFromWorkspaceId).mockResolvedValue(mockOrganization);
      vi.mocked(getContactByUserId).mockResolvedValue(mockContact);

      await expect(resolveCreateResponseContext(mockResponseInputWithUserId)).resolves.toEqual({
        contact: mockContact,
      });
      expect(getOrganizationIdFromWorkspaceId).toHaveBeenCalledWith(workspaceId);
      expect(getContactByUserId).toHaveBeenCalledWith(workspaceId, mockUserId);
    });

    test("resolves no contact and skips the lookup without a userId", async () => {
      vi.mocked(getOrganizationIdFromWorkspaceId).mockResolvedValue(mockOrganization);

      await expect(resolveCreateResponseContext(mockResponseInput)).resolves.toEqual({ contact: null });
      expect(getContactByUserId).not.toHaveBeenCalled();
    });

    test("should throw ResourceNotFoundError if organization not found", async () => {
      vi.mocked(getOrganizationIdFromWorkspaceId).mockResolvedValue(null as unknown as string);

      await expect(resolveCreateResponseContext(mockResponseInput)).rejects.toThrow(ResourceNotFoundError);
    });

    test("maps a Prisma error from the contact lookup to DatabaseError", async () => {
      vi.mocked(getOrganizationIdFromWorkspaceId).mockResolvedValue(mockOrganization);
      vi.mocked(getContactByUserId).mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError("lookup failed", { code: "P2039", clientVersion: "2.0" })
      );

      await expect(resolveCreateResponseContext(mockResponseInputWithUserId)).rejects.toThrow(DatabaseError);
    });
  });

  describe("createResponse", () => {
    const noContact = { contact: null };

    test("should link the resolved contact and snapshot its attributes", async () => {
      const mockContact = { id: "contact1", attributes: { userId: mockUserId } };
      vi.mocked(calculateTtcTotal).mockReturnValue({ total: 10 });
      vi.mocked(mockTx.response.create).mockResolvedValue({
        ...mockResponsePrisma,
      });

      const response = await createResponse(
        mockResponseInputWithUserId,
        { contact: mockContact },
        mockTx as unknown as Prisma.TransactionClient
      );

      expect(mockTx.response.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            contact: { connect: { id: mockContact.id } },
            contactAttributes: mockContact.attributes,
          }),
        })
      );
      expect(response.contact).toEqual({ id: mockContact.id, userId: mockUserId });
    });

    // Regression (ENG-7146): displayId was connected with no ownership check, so a write key could bind
    // another workspace's display to its own response (Display<->Response is 1:1).
    test.each([
      ["belongs to a different survey", displayRow({ surveyId: "other-survey-id" })],
      ["does not exist", null],
      // ENG-2241: Display<->Response is 1:1, so connecting a display another response already claims
      // silently moved it off that response instead of answering not-found.
      ["is already linked to another response", displayRow({ response: { id: responseId } })],
    ])("rejects a displayId that %s, without writing", async (_label, display) => {
      vi.mocked(mockTx.display.findUnique).mockResolvedValue(display);

      await expect(
        createResponse(mockResponseInput, noContact, mockTx as unknown as Prisma.TransactionClient)
      ).rejects.toThrow(new ResourceNotFoundError("Display", displayId));
      expect(mockTx.response.create).not.toHaveBeenCalled();
    });

    test("answers a foreign, a linked and a nonexistent displayId identically (no existence oracle)", async () => {
      const outcome = async (display: ReturnType<typeof displayRow> | null) => {
        vi.mocked(mockTx.display.findUnique).mockResolvedValue(display);
        return createResponse(
          mockResponseInput,
          noContact,
          mockTx as unknown as Prisma.TransactionClient
        ).catch((error: Error) => ({ name: error.constructor.name, message: error.message }));
      };

      const missing = await outcome(null);
      expect(await outcome(displayRow({ surveyId: "other-survey-id" }))).toEqual(missing);
      expect(await outcome(displayRow({ response: { id: responseId } }))).toEqual(missing);
    });

    test("does not look up a display when none is supplied", async () => {
      vi.mocked(mockTx.response.create).mockResolvedValue({ ...mockResponsePrisma });

      await createResponse(
        { ...mockResponseInput, displayId: undefined },
        noContact,
        mockTx as unknown as Prisma.TransactionClient
      );

      expect(mockTx.display.findUnique).not.toHaveBeenCalled();
    });

    test("connects a displayId that belongs to the survey", async () => {
      vi.mocked(mockTx.response.create).mockResolvedValue({ ...mockResponsePrisma });

      await createResponse(mockResponseInput, noContact, mockTx as unknown as Prisma.TransactionClient);

      expect(mockTx.display.findUnique).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: displayId } })
      );
      expect(mockTx.response.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ display: { connect: { id: displayId } } }),
        })
      );
    });

    test("should handle PrismaClientKnownRequestError", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("DB error", {
        code: "P2002",
        clientVersion: "2.0",
      });
      vi.mocked(mockTx.response.create).mockRejectedValue(prismaError);

      await expect(
        createResponse(mockResponseInput, noContact, mockTx as unknown as Prisma.TransactionClient)
      ).rejects.toThrow(DatabaseError);
      expect(logger.error).not.toHaveBeenCalled(); // Should be caught and re-thrown as DatabaseError
    });

    test.each([
      {
        meta: { modelName: "Response", model: "Survey", relation: "ResponseToSurvey" },
        name: "MissingSurveyError",
        message: "Survey record not found",
      },
      {
        meta: { modelName: "Response", model: "Private database details" },
        name: "MissingRelatedRecordError",
        message: "Related record not found",
      },
      {
        meta: undefined,
        name: "MissingRelatedRecordError",
        message: "Related record not found",
      },
    ])("reports $name internally and returns a generic 500 for $meta", async ({ meta, name, message }) => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("Private database details", {
        code: "P2025",
        clientVersion: "7",
        meta,
      });
      vi.mocked(prisma.response.create).mockRejectedValueOnce(prismaError);

      const error = await createResponse({ ...mockResponseInput, displayId: undefined }, noContact).catch(
        (cause: unknown) => cause
      );

      expect(error).toBeInstanceOf(DatabaseError);
      expect(error).toMatchObject({ message });
      const result = handleApiError(error);
      expect(loggableError(result.error)).toMatchObject({ errName: name });
      expect(result.response.status).toBe(500);
      expect(await result.response.json()).toEqual({
        code: "internal_server_error",
        message: "Something went wrong. Please try again.",
        details: {},
      });
    });

    test("should handle generic errors", async () => {
      const genericError = new Error("Something went wrong");
      vi.mocked(mockTx.response.create).mockRejectedValue(genericError);

      await expect(
        createResponse(mockResponseInput, noContact, mockTx as unknown as Prisma.TransactionClient)
      ).rejects.toThrow(genericError);
    });
  });

  describe("getResponsesByWorkspaceIds", () => {
    test("should return responses successfully", async () => {
      vi.mocked(prisma.response.findMany).mockResolvedValue(mockResponsesPrisma);
      vi.mocked(getResponseContact).mockReturnValue(null); // Assume no contact for simplicity

      const responses = await getResponsesByWorkspaceIds(mockWorkspaceIds, 25, 0);

      expect(validateInputs).toHaveBeenCalledTimes(1);
      expect(prisma.response.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            survey: {
              workspaceId: { in: mockWorkspaceIds },
            },
          },
          orderBy: [{ createdAt: "desc" }, { id: "desc" }],
          take: 25,
          skip: 0,
        })
      );
      expect(getResponseContact).toHaveBeenCalledTimes(mockResponsesPrisma.length);
      expect(responses).toEqual(mockTransformedResponses);
    });

    test("should return responses with limit and offset", async () => {
      vi.mocked(prisma.response.findMany).mockResolvedValue(mockResponsesPrisma);
      vi.mocked(getResponseContact).mockReturnValue(null);

      await getResponsesByWorkspaceIds(mockWorkspaceIds, mockLimit, mockOffset);

      expect(prisma.response.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          take: mockLimit,
          skip: mockOffset,
        })
      );
    });

    test("should return empty array if no responses found", async () => {
      vi.mocked(prisma.response.findMany).mockResolvedValue([]);

      const responses = await getResponsesByWorkspaceIds(mockWorkspaceIds, 25, 0);

      expect(responses).toEqual([]);
      expect(prisma.response.findMany).toHaveBeenCalled();
      expect(getResponseContact).not.toHaveBeenCalled();
    });

    test("should handle PrismaClientKnownRequestError", async () => {
      const prismaError = new Prisma.PrismaClientKnownRequestError("DB error", {
        code: "P2002",
        clientVersion: "2.0",
      });
      vi.mocked(prisma.response.findMany).mockRejectedValue(prismaError);

      await expect(getResponsesByWorkspaceIds(mockWorkspaceIds, 25, 0)).rejects.toThrow(DatabaseError);
    });

    test("should handle generic errors", async () => {
      const genericError = new Error("Something went wrong");
      vi.mocked(prisma.response.findMany).mockRejectedValue(genericError);

      await expect(getResponsesByWorkspaceIds(mockWorkspaceIds, 25, 0)).rejects.toThrow(genericError);
    });
  });
});
