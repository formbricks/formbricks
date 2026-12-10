import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { PUT } from "./route";

/**
 * The route file is configuration the operation tests can't see, since they call past the wrapper: here,
 * the audit's action and target. One audit covers the whole batch, so it targets the directory.
 */
const { mockBulkUpsert, mockGetSession, mockQueueAuditEvent } = vi.hoisted(() => ({
  mockBulkUpsert: vi.fn(),
  mockGetSession: vi.fn(),
  mockQueueAuditEvent: vi.fn(),
}));

vi.mock("@/app/api/v3/contacts/lib/bulk-contact-operations", () => ({
  bulkUpsertV3Contacts: mockBulkUpsert,
}));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mockGetSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: mockQueueAuditEvent }));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  buildAuditLogBaseObject: vi.fn((action: string, targetType: string) => ({ action, targetType })),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })) },
}));

const DIRECTORY_ID = "clsdd11111111111111111111";

const put = (body: unknown) =>
  PUT(
    new NextRequest(`http://localhost/api/v3/contact-directories/${DIRECTORY_ID}/contacts/bulk`, {
      method: "PUT",
      headers: { "content-type": "application/json", ...SAME_ORIGIN_HEADERS },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ contactDirectoryId: DIRECTORY_ID }) }
  );

describe("PUT /api/v3/contact-directories/{contactDirectoryId}/contacts/bulk", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBulkUpsert.mockResolvedValue(Response.json({ data: {} }, { status: 200 }));
    mockGetSession.mockResolvedValue({ user: { id: "user_1" } });
  });

  test("is audited as a bulk create on the contact directory", async () => {
    const response = await put({
      contacts: [{ attributes: { email: "a@example.com" } }],
    });

    expect(response.status).toBe(200);
    expect(mockBulkUpsert).toHaveBeenCalledWith(
      expect.objectContaining({ contactDirectoryId: DIRECTORY_ID, auditLog: expect.anything() })
    );
    expect(mockQueueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ action: "bulkCreated", targetType: "contactDirectory" })
    );
  });
});
