import { vi } from "vitest";
import type { WorkflowApiContext } from "../context";

export const makeAccessChecks = () => ({
  verifyRecipientsAllowed: vi.fn<WorkflowApiContext["verifyRecipientsAllowed"]>(() =>
    Promise.resolve({ disallowedEmails: [] })
  ),
  listUnreadableSurveyIds: vi.fn<WorkflowApiContext["listUnreadableSurveyIds"]>(() => Promise.resolve([])),
  loadCreateInviteChecks: vi.fn<WorkflowApiContext["loadCreateInviteChecks"]>(() =>
    Promise.resolve({ surveys: [], isContactsEnabled: true })
  ),
});
