import "@/lib/__mocks__/database";
import { vi } from "vitest";

vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn(),
}));

vi.mock("@/lib/survey/service", () => ({
  getSurvey: vi.fn(),
}));

vi.mock("@/modules/deletion-cleanup/lib/enqueue", () => ({
  enqueueSurveyDeletionCleanups: vi.fn(),
}));

vi.mock("@/modules/survey/archive/lib/purge-survey-data", () => ({
  markSurveyPurging: vi.fn(),
  markSurveyDeleting: vi.fn(),
  deleteSurveyRowsInBatches: vi.fn(),
  deleteSurveyInvitesInBatches: vi.fn(),
}));

vi.mock("@/modules/deletion-cleanup/lib/drain", () => ({
  drainDeletionCleanups: vi.fn(),
}));

vi.mock("@/modules/survey/archive/lib/retention-restart", () => ({
  restartSurveyRetention: vi.fn(),
}));

vi.mock("@/modules/ee/creatives/lib/linked-creatives", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/creatives/lib/linked-creatives")>()),
  findLinkedCreatives: vi.fn(),
  unlinkSurveyCreatives: vi.fn(),
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    error: vi.fn(),
    warn: vi.fn(),
  },
}));
vi.mock("@/modules/email/lib/email-audit-maintenance", () => ({
  requestEmailAuditErasureRequired: vi.fn().mockResolvedValue(undefined),
}));

const surveyId = "clq5n7p1q0000m7z0h5p6g3r2";

export { surveyId };
