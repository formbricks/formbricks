import "@/lib/__mocks__/database";
import { vi } from "vitest";

vi.mock("@/modules/auth/lib/oauth-consent-rows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth/lib/oauth-consent-rows")>()),
  readConsentedScopes: vi.fn(),
}));
vi.mock("../access-options", () => ({ readMcpGrantReadableWorkspaceIds: vi.fn() }));
// Tested in `grant-audit.test.ts`: here, the entries name what they were prepared from.
vi.mock("../grant-audit", () => ({
  prepareMcpGrantAudits: vi.fn((_tx: unknown, changes: unknown[]) =>
    Promise.resolve(changes.map((change) => ({ ...(change as object), organizationIds: [] })))
  ),
}));
vi.mock("../grant-store", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../grant-store")>()),
  lockMcpGrant: vi.fn(),
  narrowMcpGrantAccess: vi.fn(),
  projectMcpGrants: vi.fn(),
  repairMcpGrantsAfterFailedSave: vi.fn(),
  writeMcpGrant: vi.fn(),
}));

export const USER_ID = "user-1";
export const CLIENT_ID = "client-1";

export const at = (iso: string): Date => new Date(iso);
