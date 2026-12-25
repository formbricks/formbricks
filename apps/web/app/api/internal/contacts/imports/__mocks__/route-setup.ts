import { NextRequest } from "next/server";
import { beforeEach, vi } from "vitest";
import { SAME_ORIGIN_REQUEST_HEADERS } from "@/app/api/v3/lib/test-utils";
import type { TRateLimitConfig } from "@/modules/core/rate-limit/types/rate-limit";
import { POST } from "../route";

const mocks = vi.hoisted(() => ({
  can: vi.fn<typeof import("@/lib/authorization").can>(),
  getSession: vi.fn(),
  applyRateLimit: vi.fn<(config: TRateLimitConfig, identifier: string) => Promise<void>>(),
  queueAuditEvent: vi.fn(),
  capturePostHogEvent: vi.fn(),
  getIsContactsEnabled: vi.fn(),
  getOrganizationIdFromWorkspaceId: vi.fn(),
  createContactsFromCSV: vi.fn(),
  contactCount: vi.fn(),
  requireWorkspaceContactDirectory: vi.fn(),
}));

vi.mock("@formbricks/database", () => ({ prisma: { contact: { count: mocks.contactCount } } }));
vi.mock("@/lib/authorization", () => ({ can: mocks.can, assertCan: vi.fn() }));
vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromWorkspaceId: mocks.getOrganizationIdFromWorkspaceId,
  getWorkspaceIdFromSurveyId: vi.fn(),
}));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsContactsEnabled: mocks.getIsContactsEnabled }));
vi.mock("@/modules/ee/contacts/lib/contacts", () => ({
  ContactInSharedDirectoryError: class extends Error {},
  deleteContactInWorkspace: vi.fn(),
  getContactInWorkspace: vi.fn(),
}));
vi.mock("@/modules/ee/contacts/lib/contacts-csv-upload", () => ({
  createContactsFromCSV: mocks.createContactsFromCSV,
}));
vi.mock("@/modules/ee/contacts/lib/contact-directory", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/contacts/lib/contact-directory")>()),
  requireWorkspaceContactDirectory: mocks.requireWorkspaceContactDirectory,
}));
vi.mock("@/modules/ee/contacts/lib/update-contact-attributes", () => ({ updateContactAttributes: vi.fn() }));
vi.mock("@/modules/ee/contacts/lib/contact-survey-link", () => ({ getContactSurveyLink: vi.fn() }));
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
    organizationId: "unknown",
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
export const URL = `http://localhost/api/internal/contacts/imports?workspaceId=${WORKSPACE_ID}`;
export const DIRECTORY = { id: "cldirectory11111111111111", matchingKey: "email" as const };

export type TBody = {
  csvData: Record<string, string>[];
  duplicateContactsAction: string;
  attributeMap: Record<string, string>;
};
export const body = (overrides: Partial<TBody> = {}): TBody => ({
  csvData: [{ email: "ada@example.com", plan: "pro" }],
  duplicateContactsAction: "skip",
  attributeMap: { email: "email", plan: "plan" },
  ...overrides,
});

export const post = (
  payload: unknown,
  {
    url = URL,
    headers = SAME_ORIGIN_REQUEST_HEADERS,
  }: { url?: string; headers?: Record<string, string> } = {}
) =>
  POST(
    new NextRequest(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
    {}
  );

export const problem = async (response: Response) =>
  (await response.json()) as { detail: string; invalid_params?: { name: string; reason: string }[] };

export const importedContacts = [
  { id: "clcontact1111111111111111", workspaceId: WORKSPACE_ID, attributes: [] },
  { id: "clcontact2222222222222222", workspaceId: WORKSPACE_ID, attributes: [] },
];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.can.mockResolvedValue(true);
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.getIsContactsEnabled.mockResolvedValue(true);
  mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue(ORG_ID);
  mocks.contactCount.mockResolvedValue(40);
  mocks.createContactsFromCSV.mockResolvedValue({
    contacts: importedContacts,
    multiMatchCount: 0,
    leftOutCounts: { email: 0, userId: 0 },
  });
  mocks.requireWorkspaceContactDirectory.mockResolvedValue(DIRECTORY);
});

export { mocks };
