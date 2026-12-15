import { vi } from "vitest";
import { assertV3ContactsEnabled } from "@/app/api/v3/lib/contacts-entitlement";
import { requireV3ContactDirectoriesAccess } from "@/app/api/v3/lib/organization-access";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import type { TDirectorySave } from "@/modules/ee/contacts/directories/lib/directory-service";
import { getContactDirectoryOrganizationId } from "@/modules/ee/contacts/directories/lib/directory-service";
import type { TContactDirectory } from "@/modules/ee/contacts/directories/types";

/**
 * Shared fixtures for the `operations.*.test.ts` and `workspace-link-operations.test.ts` unit tests. The grant helpers drive mocks, so each test
 * file must `vi.mock` `@/app/api/v3/lib/organization-access`, `@/app/api/v3/lib/contacts-entitlement` and
 * `@/modules/ee/contacts/directories/lib/directory-service` itself.
 */

export const organizationId = "clorg123456789012345678901";
export const contactDirectoryId = "clcd1234567890123456789012";
export const workspaceId = "clws1234567890123456789012";
export const otherWorkspaceId = "clws2234567890123456789012";
export const userId = "clus1234567890123456789012";
export const authentication = { user: { id: userId } } as TV3Authentication;
export const requestId = "req_1";
export const instance = "/api/v3/contact-directories";

export const directory: TContactDirectory = {
  id: contactDirectoryId,
  organizationId,
  name: "Customers",
  matchingKey: "email",
  isArchived: false,
  workspaces: [{ id: workspaceId, name: "Main" }],
  contactCount: 0,
  createdAt: "2026-04-21T10:00:00.000Z",
  updatedAt: "2026-04-21T10:00:00.000Z",
};

/** A directory save that changed `previous` into `next`, everything else as `directory` has it. */
export const directorySave = (
  previous: Partial<TDirectorySave["previous"]>,
  next: Partial<TDirectorySave["next"]>
): TDirectorySave => {
  const snapshot = { name: directory.name, workspaceIds: [workspaceId], isArchived: false };
  return {
    previous: { ...snapshot, ...previous },
    next: { ...snapshot, pausedSurveyIds: [], ...next },
  };
};

export const context = () => ({ authentication, requestId, instance });
export const auditLog = () => ({ organizationId: "", targetId: "" }) as TV3AuditLog;
export const forbidden = () => new Response("refused", { status: 403 });
export const notEntitled = () => new Response("not entitled", { status: 403 });

export const grantAccess = () =>
  vi.mocked(requireV3ContactDirectoriesAccess).mockResolvedValue({ organizationId });

/** The directory resolves to its organization, with Contact directories access and the licence granted. */
export const grantDirectory = () => {
  vi.mocked(getContactDirectoryOrganizationId).mockResolvedValue(organizationId);
  grantAccess();
  vi.mocked(assertV3ContactsEnabled).mockResolvedValue(null);
};
