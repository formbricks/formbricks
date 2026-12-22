import "@/lib/__mocks__/database";
import { vi } from "vitest";
import { type TAuthzedRelationship, type TAuthzedRelationshipUpdate } from "../client";
import { AUTHZED_ERROR_CODES, AuthzedError } from "../errors";
import { type TProjectedMcpGrant } from "../mcp-grant";

export const clientMocks = { writeRelationships: vi.fn() };

vi.mock("@formbricks/logger", () => ({
  logger: { debug: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

vi.mock("../client", () => ({ getAuthzedClient: vi.fn() }));
vi.mock("../config", () => ({ isAuthzedEnabled: vi.fn() }));
vi.mock("../relationship-reads", () => ({ readAllRelationships: vi.fn() }));
vi.mock("../outbox-repository", () => ({ queueAuthzedOutboxEvents: vi.fn() }));

export const GRANT_ID = "grant-a";

export const relationship = (
  resourceType: "organization" | "workspace",
  resourceId: string,
  grantId = GRANT_ID
): TAuthzedRelationship => ({
  relation: "mcp_grant",
  resource: { objectId: resourceId, objectType: resourceType },
  subject: { objectId: grantId, objectType: "mcp_grant" },
});

export const writtenUpdates = (): TAuthzedRelationshipUpdate[] =>
  clientMocks.writeRelationships.mock.calls.flatMap(([batch]) => batch as TAuthzedRelationshipUpdate[]);

export const schemaMissingMcpGrant = (): AuthzedError => {
  const details = "relation/permission `mcp_grant` not found under definition `workspace`";
  return new AuthzedError({
    attempts: 1,
    cause: Object.assign(new Error(`9 FAILED_PRECONDITION: ${details}`), { code: 9, details }),
    code: AUTHZED_ERROR_CODES.FAILED_PRECONDITION,
    operation: "write_relationships",
    retryable: false,
  });
};

export const workspaces = (...workspaceIds: string[]): TProjectedMcpGrant => ({
  id: GRANT_ID,
  access: "workspaces",
  workspaceIds,
});
