import { vi } from "vitest";
import type { createResponseWithQuotaEvaluation } from "../lib/response";
import { POST } from "../route";

/**
 * The v1 sibling of the v2 POST boundary test. Both versions are live and each has its own handler,
 * so a contract wired into one and not the other would leave a public endpoint through which a
 * crafted body still writes whatever it likes into `response.data`.
 *
 * `withV1ApiWrapper` is reduced to its handler: everything it adds — auth, rate limiting, audit
 * logging — is orthogonal to what is being proved here, and mocking it away is what keeps this test
 * about the contract.
 */
const mocks = vi.hoisted(() => ({
  applyIPRateLimit: vi.fn(),
  createQuotaFullObject: vi.fn(),
  createResponseWithQuotaEvaluation: vi.mocked(vi.fn<typeof createResponseWithQuotaEvaluation>(), {
    partial: true,
    deep: true,
  }),
  enforceVerifiedEmailGate: vi.fn(),
  findRecentDuplicateResponse: vi.fn(),
  getContactByUserId: vi.fn(),
  getWorkspaceContactDirectory: vi.fn(),
  getOpenedByCreativeMeta: vi.fn(),
  formatValidationErrorsForV1Api: vi.fn(<T>(errors: T) => errors),
  getClientIpFromHeaders: vi.fn(),
  getIsContactsEnabled: vi.fn(),
  getOrganizationIdFromWorkspaceId: vi.fn(),
  getSurvey: vi.fn(),
  resolveClientApiIds: vi.fn(),
  sendToPipeline: vi.fn(),
  validateClientFileUploads: vi.fn(),
  validateResponseData: vi.fn(),
  validateSingleUseResponseInput: vi.fn(),
  verifyLinkSurveyPinToken: vi.fn(),
  verifyResponseRecaptcha: vi.fn(),
}));

// The distribution check reads the database; its behaviour is covered by the client write integration tests
// (`distribution.integration.test.ts`). Here every write goes through no distribution.
vi.mock("@/modules/distributions/lib/write-distribution", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/distributions/lib/write-distribution")>()),
  checkWriteDistribution: vi.fn(() => Promise.resolve({ refused: false, distribution: null })),
  checkStoredResponseDistribution: vi.fn(() => Promise.resolve({ refused: false, distribution: null })),
}));

vi.mock("@/app/lib/api/with-api-logging", () => ({
  withV1ApiWrapper: ({ handler }: { handler: unknown }) => handler,
}));

vi.mock("@/app/api/client/[workspaceId]/responses/lib/single-use", () => ({
  validateSingleUseResponseInput: mocks.validateSingleUseResponseInput,
}));

vi.mock("@/app/lib/pipelines", () => ({
  sendToPipeline: mocks.sendToPipeline,
}));

vi.mock("@/lib/survey/service", () => ({
  getSurvey: mocks.getSurvey,
}));

vi.mock("@/lib/utils/client-ip", () => ({
  getClientIpFromHeaders: mocks.getClientIpFromHeaders,
}));

vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromWorkspaceId: mocks.getOrganizationIdFromWorkspaceId,
}));

vi.mock("@/lib/utils/resolve-client-id", () => ({
  resolveClientApiIds: mocks.resolveClientApiIds,
}));

vi.mock("@/modules/api/lib/validation", () => ({
  formatValidationErrorsForV1Api: mocks.formatValidationErrorsForV1Api,
  validateResponseData: mocks.validateResponseData,
}));

vi.mock("@/modules/api/lib/verify-response-recaptcha", () => ({
  verifyResponseRecaptcha: mocks.verifyResponseRecaptcha,
}));

vi.mock("@/modules/ee/license-check/lib/utils", () => ({
  getIsContactsEnabled: mocks.getIsContactsEnabled,
}));

vi.mock("@/modules/ee/creatives/lib/attribution", () => ({
  getOpenedByCreativeMeta: mocks.getOpenedByCreativeMeta,
}));

vi.mock("@/modules/ee/quotas/lib/helpers", () => ({
  createQuotaFullObject: mocks.createQuotaFullObject,
}));

vi.mock("@/modules/storage/utils", () => ({
  validateClientFileUploads: mocks.validateClientFileUploads,
}));

vi.mock("@/modules/survey/link/lib/pin-token", () => ({
  verifyLinkSurveyPinToken: mocks.verifyLinkSurveyPinToken,
}));

vi.mock("@/modules/survey/link/lib/verify-email-gate", () => ({
  enforceVerifiedEmailGate: mocks.enforceVerifiedEmailGate,
  VERIFIED_EMAIL_RESPONSE_KEY: "verifiedEmail",
}));

vi.mock("@/app/api/client/[workspaceId]/responses/lib/duplicate-response", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  findRecentDuplicateResponse: mocks.findRecentDuplicateResponse,
}));

vi.mock("@/modules/ee/contacts/lib/contact-directory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/contacts/lib/contact-directory")>()),
  getWorkspaceContactDirectory: mocks.getWorkspaceContactDirectory,
}));

vi.mock("../lib/contact", () => ({
  getContactByUserId: mocks.getContactByUserId,
}));

vi.mock("../lib/response", () => ({
  createResponseWithQuotaEvaluation: mocks.createResponseWithQuotaEvaluation,
}));

vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));

export const workspaceId = "lygo31gfsexlr4lh6rq8dxyl";
export const surveyId = "cgt5e6dw1vsf1bv2ki5gj845";
export const responseId = "c9471238d6c542b4bd1300e4";

export const getSurveyWithFields = (embeddedFields: unknown[]) => ({
  id: surveyId,
  workspaceId,
  status: "inProgress",
  blocks: [{ id: "block_1", elements: [{ id: "q1" }] }],
  questions: [],
  embeddedFields,
  isCaptureIpEnabled: false,
  isAnonymizeResponsesEnabled: false,
});

export const postRawBody = async (data: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
  const req = new Request(`https://api.test/api/v1/client/${workspaceId}/responses`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ surveyId, finished: false, data, ...extra }),
  });

  return (POST as unknown as (params: unknown) => Promise<{ response: Response }>)({
    req,
    props: { params: Promise.resolve({ workspaceId }) },
  });
};

export { mocks };
