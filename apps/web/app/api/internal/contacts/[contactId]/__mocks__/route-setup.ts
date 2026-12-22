import { NextRequest } from "next/server";
import { beforeEach, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { POST } from "../personal-links/route";

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  getSession: vi.fn(),
  applyRateLimit: vi.fn(),
  queueAuditEvent: vi.fn(),
  capturePostHogEvent: vi.fn(),
  getIsContactsEnabled: vi.fn(),
  getOrganizationIdFromWorkspaceId: vi.fn(),
  getWorkspaceIdFromSurveyId: vi.fn(),
  deleteContactInWorkspace: vi.fn(),
  getContactInWorkspace: vi.fn(),
  updateContactAttributes: vi.fn(),
  getContactSurveyLink: vi.fn(),
}));

vi.mock("@/lib/authorization", () => ({ can: mocks.can, assertCan: vi.fn() }));
vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromWorkspaceId: mocks.getOrganizationIdFromWorkspaceId,
  getWorkspaceIdFromSurveyId: mocks.getWorkspaceIdFromSurveyId,
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsContactsEnabled: mocks.getIsContactsEnabled }));
vi.mock("@/modules/ee/contacts/lib/contacts", async () => {
  const { OperationNotAllowedError: Refusal } = await import("@formbricks/types/errors");
  return {
    ContactInSharedDirectoryError: class extends Refusal {
      constructor() {
        super(
          "This contact is in a contact directory that other workspaces use, or has responses or survey invites in another workspace, so it can't be deleted."
        );
      }
    },
    deleteContactInWorkspace: mocks.deleteContactInWorkspace,
    getContactInWorkspace: mocks.getContactInWorkspace,
  };
});
vi.mock("@/modules/ee/contacts/lib/contacts-csv-upload", () => ({ createContactsFromCSV: vi.fn() }));
vi.mock("@/modules/ee/contacts/lib/update-contact-attributes", () => ({
  updateContactAttributes: mocks.updateContactAttributes,
}));
vi.mock("@/modules/ee/contacts/lib/contact-survey-link", () => ({
  getContactSurveyLink: mocks.getContactSurveyLink,
}));
vi.mock("@/lib/posthog", () => ({ capturePostHogEvent: mocks.capturePostHogEvent }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: mocks.queueAuditEvent }));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  buildAuditLogBaseObject: vi.fn((action: string, targetType: string) => ({
    action,
    targetType,
    targetId: "unknown",
    status: "failure",
  })),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

export const USER_ID = "cluser1111111111111111111";
export const ORG_ID = "clorg11111111111111111111";
export const WORKSPACE_ID = "clwork1111111111111111111";
export const CONTACT_ID = "clcontact1111111111111111";
export const SURVEY_ID = "clsurvey11111111111111111";
export const BASE = `http://localhost/api/internal/contacts/${CONTACT_ID}`;
export const props = { params: Promise.resolve({ contactId: CONTACT_ID }) } as never;

export const storedContact = { id: CONTACT_ID, workspaceId: WORKSPACE_ID };

export const send = (method: "PUT" | "POST", url: string, body: unknown, headers = SAME_ORIGIN_HEADERS) =>
  new NextRequest(url, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
export const createLink = (body: unknown = { surveyId: SURVEY_ID }) =>
  POST(send("POST", `${BASE}/personal-links`, body), props);

export const checkedActions = () => mocks.can.mock.calls.map(([, action, resource]) => [action, resource]);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.can.mockResolvedValue(true);
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.getIsContactsEnabled.mockResolvedValue(true);
  mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue(ORG_ID);
  mocks.getWorkspaceIdFromSurveyId.mockResolvedValue(WORKSPACE_ID);
  mocks.deleteContactInWorkspace.mockResolvedValue(storedContact);
  mocks.getContactInWorkspace.mockResolvedValue(storedContact);
  mocks.updateContactAttributes.mockResolvedValue({ updatedAttributes: { email: "ada@example.com" } });
  mocks.getContactSurveyLink.mockResolvedValue({ ok: true, data: "https://f.test/c/token" });
});

export { mocks };
