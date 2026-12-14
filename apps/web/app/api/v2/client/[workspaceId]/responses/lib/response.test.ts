import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { TContactAttributes } from "@formbricks/types/contact-attribute";
import {
  DatabaseError,
  InvalidInputError,
  ResourceNotFoundError,
  UniqueConstraintError,
} from "@formbricks/types/errors";
import { TResponseWithQuotaFull, TSurveyQuota } from "@formbricks/types/quota";
import { TResponse } from "@formbricks/types/responses";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { TTag } from "@formbricks/types/tags";
import { TResponseInputV2 } from "@/app/api/v2/client/[workspaceId]/responses/types/response";
import { getOrganization } from "@/lib/organization/service";
import { calculateTtcTotal } from "@/lib/response/utils";
import { getOrganizationIdFromWorkspaceId } from "@/lib/utils/helper";
import { validateInputs } from "@/lib/utils/validate";
import {
  evaluateResponseQuotas,
  loadQuotaEvaluationContext,
} from "@/modules/ee/quotas/lib/evaluation-service";
import { getContact } from "./contact";
import { createResponse, createResponseWithQuotaEvaluation, resolveCreateResponseContext } from "./response";

let mockIsFormbricksCloud = false;

vi.mock("@/lib/constants", () => ({
  get IS_FORMBRICKS_CLOUD() {
    return mockIsFormbricksCloud;
  },
  IS_PRODUCTION: false,
  POSTHOG_KEY: undefined,
  FB_LOGO_URL: "https://example.com/mock-logo.png",
  ENCRYPTION_KEY: "mock-encryption-key",
  ENTERPRISE_LICENSE_KEY: "mock-enterprise-license-key",
  GITHUB_ID: "mock-github-id",
  GITHUB_SECRET: "mock-github-secret",
  GOOGLE_CLIENT_ID: "mock-google-client-id",
  GOOGLE_CLIENT_SECRET: "mock-google-client-secret",
  AZUREAD_CLIENT_ID: "mock-azuread-client-id",
  AZUREAD_CLIENT_SECRET: "mock-azure-client-secret",
  AZUREAD_TENANT_ID: "mock-azuread-tenant-id",
  OIDC_CLIENT_ID: "mock-oidc-client-id",
  OIDC_CLIENT_SECRET: "mock-oidc-client-secret",
  OIDC_ISSUER: "mock-oidc-issuer",
  OIDC_DISPLAY_NAME: "mock-oidc-display-name",
  OIDC_SIGNING_ALGORITHM: "mock-oidc-signing-algorithm",
  SAML_DATABASE_URL: "mock-saml-database-url",
  WEBAPP_URL: "mock-webapp-url",
  SMTP_HOST: "mock-smtp-host",
  SMTP_PORT: "mock-smtp-port",
  STRIPE_API_VERSION: "2026-01-28.clover",
  COMMUNITY_WORKSPACE_LIMIT: 1,
  CLOUD_HOBBY_WORKSPACE_LIMIT: 1,
}));

vi.mock("@/lib/organization/service");
vi.mock("@/lib/response/utils", async (importOriginal) => ({
  // keep the real normalizeResponseLanguage; calculateTtcTotal stays mockable (tests configure it)
  ...(await importOriginal<typeof import("@/lib/response/utils")>()),
  calculateTtcTotal: vi.fn(),
}));
vi.mock("@/lib/utils/helper");
vi.mock("@/lib/utils/validate");
vi.mock("@/modules/ee/quotas/lib/evaluation-service");
vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    response: {
      create: vi.fn(),
    },
  },
}));
vi.mock("@formbricks/logger");
vi.mock("./contact");

const workspaceId = "test-workspace-id";
const surveyId = "test-survey-id";
const organizationId = "test-organization-id";
const responseId = "test-response-id";
const contactId = "test-contact-id";
const userId = "test-user-id";

const mockOrganization = {
  id: organizationId,
  name: "Test Org",
  billing: {
    limits: { monthly: { responses: 100 } },
  },
};

const mockContact: { id: string; attributes: TContactAttributes } = {
  id: contactId,
  attributes: { userId: userId, email: "test@example.com" },
};

const mockResponseInput: TResponseInputV2 = {
  workspaceId,
  surveyId,
  contactId: null,
  displayId: null,
  finished: false,
  data: { question1: "answer1" },
  meta: { source: "web" },
  ttc: { question1: 1000 },
  singleUseId: null,
  language: "en",
  variables: {},
  createdAt: new Date(),
  updatedAt: new Date(),
};

const mockResponsePrisma = {
  id: responseId,
  createdAt: new Date(),
  updatedAt: new Date(),
  surveyId,
  finished: false,
  data: { question1: "answer1" },
  meta: { source: "web" },
  ttc: { question1: 1000 },
  variables: {},
  contactAttributes: {},
  singleUseId: null,
  language: "en",
  displayId: null,
  tags: [],
};

const expectedResponse: TResponse = {
  ...mockResponsePrisma,
  contact: null,
  tags: [],
};

const mockQuota: TSurveyQuota = {
  id: "quota-id",
  createdAt: new Date(),
  updatedAt: new Date(),
  surveyId,
  name: "Test Quota",
  limit: 100,
  logic: {
    connector: "and",
    conditions: [],
  },
  action: "endSurvey",
  endingCardId: "ending-card-id",
  countPartialSubmissions: false,
};

const noContact = { contact: null };

type MockTx = {
  response: {
    create: ReturnType<typeof vi.fn>;
  };
};
let mockTx: MockTx;

describe("createResponse V2", () => {
  beforeEach(() => {
    vi.resetAllMocks();

    mockTx = {
      response: {
        create: vi.fn(),
      },
    };
    vi.mocked(prisma.$transaction).mockImplementation(((cb: (tx: MockTx) => Promise<unknown>) =>
      cb(mockTx)) as never);

    vi.mocked(validateInputs).mockImplementation((() => {}) as typeof validateInputs);
    vi.mocked(getOrganizationIdFromWorkspaceId).mockResolvedValue(organizationId);
    vi.mocked(getOrganization, { partial: true, deep: true }).mockResolvedValue(mockOrganization);
    vi.mocked(getContact).mockResolvedValue(mockContact);
    vi.mocked(mockTx.response.create, { partial: true, deep: true }).mockResolvedValue(mockResponsePrisma);
    vi.mocked(calculateTtcTotal).mockImplementation((ttc) => ({
      ...ttc,
      _total: Object.values(ttc).reduce((a, b) => a + b, 0),
    }));
    vi.mocked(evaluateResponseQuotas).mockResolvedValue({
      shouldEndSurvey: false,
      quotaFull: null,
    });
  });

  afterEach(() => {
    mockIsFormbricksCloud = false;
  });

  test("should throw UniqueConstraintError on P2002 with singleUseId target", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
      code: "P2002",
      clientVersion: "test",
      meta: { driverAdapterError: { cause: { constraint: { fields: ["surveyId", "singleUseId"] } } } },
    });
    vi.mocked(mockTx.response.create).mockRejectedValue(prismaError);
    await expect(
      createResponse(mockResponseInput, noContact, mockTx as unknown as Prisma.TransactionClient)
    ).rejects.toThrow(UniqueConstraintError);
  });

  // ENG-2251: a P2002 on this create can only be one of the response table's unique constraints,
  // so an unmatched (or unrecoverable) target is still a duplicate — a 409, never a 500.
  test("should throw UniqueConstraintError on P2002 without singleUseId or displayId target", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
      code: "P2002",
      clientVersion: "test",
      meta: { driverAdapterError: { cause: { constraint: { fields: ["someOtherField"] } } } },
    });
    vi.mocked(mockTx.response.create).mockRejectedValue(prismaError);
    await expect(
      createResponse(mockResponseInput, noContact, mockTx as unknown as Prisma.TransactionClient)
    ).rejects.toThrow(UniqueConstraintError);
  });

  test("should throw InvalidInputError on P2002 with displayId target (race condition)", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
      code: "P2002",
      clientVersion: "test",
      meta: { driverAdapterError: { cause: { constraint: { fields: ["displayId"] } } } },
    });
    vi.mocked(mockTx.response.create).mockRejectedValue(prismaError);
    await expect(
      createResponse(mockResponseInput, noContact, mockTx as unknown as Prisma.TransactionClient)
    ).rejects.toThrow(InvalidInputError);
  });

  test("should throw DatabaseError on non-P2002 Prisma known request error", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("Test Prisma Error", {
      code: "P2025",
      clientVersion: "test",
    });
    vi.mocked(mockTx.response.create).mockRejectedValue(prismaError);
    await expect(
      createResponse(mockResponseInput, noContact, mockTx as unknown as Prisma.TransactionClient)
    ).rejects.toThrow(DatabaseError);
  });

  test("should throw original error on other errors", async () => {
    const genericError = new Error("Generic database error");
    vi.mocked(mockTx.response.create).mockRejectedValue(genericError);
    await expect(
      createResponse(mockResponseInput, noContact, mockTx as unknown as Prisma.TransactionClient)
    ).rejects.toThrow(genericError);
  });

  test("should correctly map prisma tags to response tags", async () => {
    const mockTag: TTag = {
      id: "tag1",
      name: "Tag 1",
      workspaceId,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const prismaResponseWithTags = {
      ...mockResponsePrisma,
      tags: [{ tag: mockTag }],
    };

    vi.mocked(mockTx.response.create, { partial: true, deep: true }).mockResolvedValue(
      prismaResponseWithTags
    );

    const result = await createResponse(
      mockResponseInput,
      noContact,
      mockTx as unknown as Prisma.TransactionClient
    );
    expect(result.tags).toEqual([mockTag]);
  });

  test("should persist endingId when provided", async () => {
    await createResponse(
      { ...mockResponseInput, finished: true, endingId: "ending-card-id" },
      noContact,
      mockTx as unknown as Prisma.TransactionClient
    );

    expect(mockTx.response.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          finished: true,
          endingId: "ending-card-id",
        }),
      })
    );
  });

  test("should default endingId to null when not provided", async () => {
    await createResponse(mockResponseInput, noContact, mockTx as unknown as Prisma.TransactionClient);

    expect(mockTx.response.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          endingId: null,
        }),
      })
    );
  });

  test("should link the resolved contact and snapshot its attributes", async () => {
    const result = await createResponse(
      { ...mockResponseInput, contactId },
      { contact: mockContact },
      mockTx as unknown as Prisma.TransactionClient
    );

    expect(mockTx.response.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          contact: { connect: { id: contactId } },
          contactAttributes: mockContact.attributes,
        }),
      })
    );
    expect(result.contact).toEqual({
      id: contactId,
      userId,
    });
  });

  test("should create response without contact when none was resolved", async () => {
    const result = await createResponse(
      { ...mockResponseInput, contactId },
      noContact,
      mockTx as unknown as Prisma.TransactionClient
    );
    const createArgs = mockTx.response.create.mock.calls[0][0];

    expect(createArgs.data).not.toHaveProperty("contact");
    expect(createArgs.data).not.toHaveProperty("contactAttributes");
    expect(result.contact).toBeNull();
  });
});

describe("resolveCreateResponseContext V2", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getOrganizationIdFromWorkspaceId).mockResolvedValue(organizationId);
    vi.mocked(getOrganization).mockResolvedValue(
      mockOrganization as Awaited<ReturnType<typeof getOrganization>>
    );
    vi.mocked(getContact).mockResolvedValue(mockContact);
  });

  test("throws ResourceNotFoundError if the organization is not found", async () => {
    vi.mocked(getOrganization).mockResolvedValue(null);
    await expect(resolveCreateResponseContext(mockResponseInput)).rejects.toThrow(ResourceNotFoundError);
  });

  test("resolves the contact when it belongs to the workspace", async () => {
    await expect(resolveCreateResponseContext({ workspaceId, contactId })).resolves.toEqual({
      contact: mockContact,
    });
    expect(getContact).toHaveBeenCalledWith(contactId, workspaceId);
  });

  test("resolves no contact when it is not found in the workspace", async () => {
    vi.mocked(getContact).mockResolvedValue(null);
    await expect(resolveCreateResponseContext({ workspaceId, contactId })).resolves.toEqual({
      contact: null,
    });
  });

  test("maps a Prisma error from the contact lookup to DatabaseError", async () => {
    vi.mocked(getContact).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("lookup failed", { code: "P2039", clientVersion: "test" })
    );
    await expect(resolveCreateResponseContext({ workspaceId, contactId })).rejects.toThrow(DatabaseError);
  });

  test("skips the contact lookup without a contactId", async () => {
    await expect(resolveCreateResponseContext(mockResponseInput)).resolves.toEqual({ contact: null });
    expect(getContact).not.toHaveBeenCalled();
  });
});

describe("createResponseWithQuotaEvaluation V2", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockTx = {
      response: {
        create: vi.fn(),
      },
    };
    vi.mocked(prisma.$transaction).mockImplementation(((cb: (tx: MockTx) => Promise<unknown>) =>
      cb(mockTx)) as never);
    vi.mocked(getOrganizationIdFromWorkspaceId).mockResolvedValue(organizationId);
    vi.mocked(getOrganization, { partial: true, deep: true }).mockResolvedValue(mockOrganization);
    vi.mocked(getContact).mockResolvedValue(mockContact);
    vi.mocked(mockTx.response.create, { partial: true, deep: true }).mockResolvedValue(mockResponsePrisma);
    vi.mocked(calculateTtcTotal).mockImplementation((ttc) => ({
      ...ttc,
      _total: Object.values(ttc).reduce((a, b) => a + b, 0),
    }));
    vi.mocked(evaluateResponseQuotas).mockResolvedValue({
      shouldEndSurvey: false,
      quotaFull: null,
    });
  });

  test("should create response and return it without quotaFull when no quota is full", async () => {
    const result = await createResponseWithQuotaEvaluation(mockResponseInput);

    expect(result).toEqual(expectedResponse);
    expect(evaluateResponseQuotas).toHaveBeenCalledWith({
      surveyId: mockResponseInput.surveyId,
      responseId: expectedResponse.id,
      data: mockResponseInput.data,
      variables: mockResponseInput.variables,
      language: "en-US", // canonicalized from "en"
      responseFinished: expectedResponse.finished,
      // The row just written, so `reserved` quota operands resolve (ENG-1840).
      response: expect.objectContaining({ id: expectedResponse.id }),
      tx: mockTx,
    });
  });

  test("hands the survey the route loaded to the quota load, so it isn't read again (ENG-7972)", async () => {
    const loadedSurvey = { id: mockResponseInput.surveyId } as TSurvey;

    await createResponseWithQuotaEvaluation(mockResponseInput, undefined, loadedSurvey);

    expect(loadQuotaEvaluationContext).toHaveBeenCalledWith(mockResponseInput.surveyId, loadedSurvey);
  });

  test("reads the organization and contact before opening its transaction, not inside it (ENG-3285)", async () => {
    const result = await createResponseWithQuotaEvaluation({ ...mockResponseInput, contactId });

    const transactionOpenedAt = vi.mocked(prisma.$transaction).mock.invocationCallOrder[0];
    for (const read of [getOrganizationIdFromWorkspaceId, getOrganization, getContact]) {
      expect(vi.mocked(read).mock.invocationCallOrder[0]).toBeLessThan(transactionOpenedAt);
    }
    expect(mockTx.response.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ contact: { connect: { id: contactId } } }),
      })
    );
    expect(result.contact).toEqual({ id: contactId, userId });
  });

  test("should include quotaFull in response when quota evaluation returns a full quota", async () => {
    vi.mocked(evaluateResponseQuotas).mockResolvedValue({
      shouldEndSurvey: false,
      quotaFull: mockQuota,
    });

    const result: TResponseWithQuotaFull = await createResponseWithQuotaEvaluation(mockResponseInput);

    expect(result).toEqual({
      ...expectedResponse,
      quotaFull: mockQuota,
    });
    expect(evaluateResponseQuotas).toHaveBeenCalledWith({
      surveyId: mockResponseInput.surveyId,
      responseId: expectedResponse.id,
      data: mockResponseInput.data,
      variables: mockResponseInput.variables,
      language: "en-US", // canonicalized from "en"
      responseFinished: expectedResponse.finished,
      // The row just written, so `reserved` quota operands resolve (ENG-1840).
      response: expect.objectContaining({ id: expectedResponse.id }),
      tx: mockTx,
    });
  });
});
