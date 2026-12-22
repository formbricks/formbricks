import { vi } from "vitest";

vi.mock("@/modules/email", () => ({ sendSurveyRetentionNoticeEmail: vi.fn() }));
vi.mock("@/modules/storage/service", () => ({ deleteFile: vi.fn(), deleteSurveyUploadFolder: vi.fn() }));
vi.mock("@/modules/hub/service", () => ({ deleteFeedbackRecord: vi.fn(), listFeedbackRecords: vi.fn() }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEventWithoutRequest: vi.fn().mockResolvedValue(undefined),
}));

const DAY = 24 * 60 * 60 * 1000;
export const ago = (days: number) => new Date(Date.now() - days * DAY);
// warnDays 30, periodDays 365: due for the reminder after 335 days, for deletion after 365.
export const WARN = 30;
export const PERIOD = 365;
