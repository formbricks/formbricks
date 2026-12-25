import { vi } from "vitest";
import type { WorkflowApiContext } from "../context";

export const makeAccessChecks = () => ({
  verifyRecipientsAllowed: vi
    .fn<WorkflowApiContext["verifyRecipientsAllowed"]>()
    .mockResolvedValue({ disallowedEmails: [] }),
  listUnreadableSurveyIds: vi.fn<WorkflowApiContext["listUnreadableSurveyIds"]>().mockResolvedValue([]),
  loadCreateInviteChecks: vi
    .fn<WorkflowApiContext["loadCreateInviteChecks"]>()
    .mockResolvedValue({ surveys: [], isContactsEnabled: true }),
});
