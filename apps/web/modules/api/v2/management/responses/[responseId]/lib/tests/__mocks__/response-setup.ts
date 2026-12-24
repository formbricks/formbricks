import { responseId, responseInput } from "../__mocks__/response.mock";
import { vi } from "vitest";
import { prisma } from "@formbricks/database";
import { requestEmailAuditErasureRequired } from "@/modules/email/lib/email-audit-maintenance";

// ENG-1923 fixtures: the response's own tenant + a display that legitimately belongs to it.
export const responseWorkspaceId = "ws_mock_workspace_id";
export const existingResponseRow = {
  surveyId: responseInput.surveyId,
  contactId: responseInput.contactId,
  survey: { workspaceId: responseWorkspaceId },
};
// The tenant anchor the PUT route resolves before calling the update.
export const anchor = { workspaceId: responseWorkspaceId, surveyId: existingResponseRow.surveyId };
export const validDisplay = {
  surveyId: responseInput.surveyId,
  workspaceId: responseWorkspaceId,
  responseId, // linked to this response (self) → allowed on update
  contactId: responseInput.contactId,
};

vi.mock("../../display", () => ({
  deleteDisplay: vi.fn(),
}));

vi.mock("@/modules/storage/lib/replaced-signature-files", () => ({
  enqueueReplacedSignatureFileCleanup: vi.fn(),
}));

vi.mock("@/modules/ee/license-check/lib/quotas-api", () => ({
  evaluateResponseQuotas: vi.fn(),
  loadQuotaEvaluationContext: vi.fn(),
  lockQuotaResponseCompletion: vi.fn(),
}));

vi.mock("@/modules/survey-invites/lib/link", () => ({ recordSurveyInviteCompletion: vi.fn() }));

vi.mock("@/lib/display/service", () => ({
  getDisplayForResponseValidation: vi.fn(),
}));

vi.mock("@/modules/email/lib/email-audit-maintenance", () => ({
  requestEmailAuditErasureRequired: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/modules/deletion-cleanup/lib/enqueue", () => ({
  enqueueResponsesDeletionCleanups: vi.fn(),
}));

vi.mock("@/modules/deletion-cleanup/lib/drain", () => ({
  drainDeletionCleanups: vi.fn().mockResolvedValue({ done: 0, again: 0, failed: 0 }),
}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn(),
    response: {
      findUnique: vi.fn(),
      delete: vi.fn(),
      update: vi.fn(),
    },
    contact: {
      findUnique: vi.fn(),
    },
    display: {
      delete: vi.fn(),
    },
    survey: {
      findUnique: vi.fn(),
    },
  },
}));

export const resetResponseMocks = () => {
  vi.clearAllMocks();
  vi.mocked(prisma.$transaction).mockImplementation(async (callback) => callback(prisma));
  vi.mocked(requestEmailAuditErasureRequired).mockResolvedValue(undefined);
};
