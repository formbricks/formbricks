import "@/lib/__mocks__/database";
import { vi } from "vitest";
import { mockDeep } from "vitest-mock-extended";
import type { Prisma } from "@formbricks/database/prisma";
import { type TStoredMcpGrant } from "../grant-store";

vi.mock("@formbricks/logger", () => ({
  logger: { debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

vi.mock("@/lib/authzed/mcp-grant", () => ({
  deleteMcpGrantRelationshipsBeforeCommit: vi.fn(),
  reconcileMcpGrantRelationships: vi.fn(),
  removeDeletedMcpGrantRelationships: vi.fn(),
}));

vi.mock("../access-options", () => ({ resolveMcpGrantSelection: vi.fn() }));
vi.mock("@/lib/authzed/outbox-repository", () => ({ queueAuthzedOutboxEvents: vi.fn() }));

vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEventBackground: vi.fn(),
}));

export const USER_ID = "user-1";
export const CLIENT_ID = "client-1";
export const GRANT_ID = "grant-1";

export const row = (
  overrides: Partial<{
    access: "all" | "organizations" | "workspaces";
    organizations: string[];
    permissions: unknown;
    workspaces: string[];
  }> = {}
) => ({
  id: GRANT_ID,
  userId: USER_ID,
  clientId: CLIENT_ID,
  access: overrides.access ?? "all",
  permissions: overrides.permissions ?? { surveys: "read" },
  organizations: (overrides.organizations ?? []).map((organizationId) => ({ organizationId })),
  workspaces: (overrides.workspaces ?? []).map((workspaceId) => ({ workspaceId })),
});

export const stored = (overrides: Partial<TStoredMcpGrant> = {}): TStoredMcpGrant =>
  ({
    id: GRANT_ID,
    userId: USER_ID,
    clientId: CLIENT_ID,
    permissions: { surveys: "read" },
    access: "all",
    ...overrides,
  }) as TStoredMcpGrant;

export const newTx = () => mockDeep<Prisma.TransactionClient>();
