import { vi } from "vitest";
import type { TContactAttributeKey } from "@formbricks/types/contact-attribute-key";
import type { TV3ContactAttributeKeyResource } from "@/app/api/v3/contact-attribute-keys/serializers";
import {
  type TV3ContactDirectoryContents,
  requireV3ContactDirectoryContentsWrite,
} from "@/app/api/v3/lib/contact-directory-contents";
import { problemForbidden } from "@/app/api/v3/lib/response";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";

/**
 * Fixtures shared by `key-operations.read-create.test.ts` and `key-operations.patch-delete.test.ts`.
 * Each test file declares its own `vi.mock` lines (they are hoisted per file); the helpers here only
 * drive the mocks those lines set up.
 */

export const contactDirectoryId = "clcd0000000000000000000001";
export const contactAttributeKeyId = "clak0000000000000000000001";
export const organizationId = "clorg000000000000000000001";
export const workspaceId = "clws0000000000000000000001";
export const requestId = "req_1";
export const instance = "/api/v3/contact-directories/x/contact-attribute-keys";

export const storedAt = new Date("2026-04-21T10:00:00.000Z");

export const keyRow = (overrides: Partial<TContactAttributeKey> = {}): TContactAttributeKey => ({
  id: contactAttributeKeyId,
  createdAt: storedAt,
  updatedAt: storedAt,
  isUnique: false,
  key: "plan",
  name: "Plan",
  description: "Subscription plan",
  type: "custom",
  dataType: "string",
  workspaceId,
  ...overrides,
});

export const serialized = (
  overrides: Partial<TV3ContactAttributeKeyResource> = {}
): TV3ContactAttributeKeyResource => ({
  id: contactAttributeKeyId,
  key: "plan",
  name: "Plan",
  description: "Subscription plan",
  type: "custom",
  dataType: "string",
  isUnique: false,
  createdAt: storedAt.toISOString(),
  updatedAt: storedAt.toISOString(),
  ...overrides,
});

export const newAuditLog = (): TV3AuditLog => ({
  action: "created",
  targetType: "contactAttributeKey",
  userId: "unknown",
  userType: "api",
  targetId: "unknown",
  organizationId: "unknown",
  status: "failure",
  apiUrl: `http://localhost${instance}`,
});

export const context = (auditLog?: TV3AuditLog) => ({
  authentication: null,
  requestId,
  instance,
  ...(auditLog ? { auditLog } : {}),
});

export const address = { contactDirectoryId, contactAttributeKeyId };

export const forbidden = () => problemForbidden(requestId, undefined, instance);

/** The gate grants every test by default: two linked workspaces, the first one authorized first. */
export const grantDirectoryAccess = () => {
  const access: TV3ContactDirectoryContents = {
    contactDirectoryId,
    organizationId,
    matchingKey: "email",
    workspaceIds: [workspaceId, "clws0000000000000000000002"],
  };
  vi.mocked(requireV3ContactDirectoryContentsWrite).mockResolvedValue(access);
};
