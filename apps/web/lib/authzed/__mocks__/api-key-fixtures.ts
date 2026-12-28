import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { vi } from "vitest";
import type { TAuthzedClient, TAuthzedRelationshipUpdate } from "../client";

export const clientMocks = {
  deleteRelationships: vi.fn<TAuthzedClient["deleteRelationships"]>(),
  writeRelationships: vi.fn<TAuthzedClient["writeRelationships"]>(),
};

vi.mock("@formbricks/database", () => ({
  prisma: {
    apiKey: {
      findMany: vi.fn(),
    },
  },
}));

vi.mock("@formbricks/logger", () => ({
  logger: {
    debug: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock("../client", () => ({
  getAuthzedClient: vi.fn(),
}));

vi.mock("../config", () => ({
  isAuthzedEnabled: vi.fn(),
}));

export const { prisma } = await import("@formbricks/database");
export const { logger } = await import("@formbricks/logger");
export const { getAuthzedClient } = await import("../client");
export const { isAuthzedEnabled } = await import("../config");
export const { AUTHZED_MAX_PARALLEL_RELATIONSHIP_DELETES } = await import("../constants");
export const { AUTHZED_ERROR_CODES, AuthzedError } = await import("../errors");
export const { reconcileApiKeyRelationships } = await import("../api-key");
export type { TAuthzedRelationshipUpdate };

export const API_KEY_ID = "api-key-private-id";
export const ORGANIZATION_ID = "organization-private-id";
export const WORKSPACE_ID = "workspace-private-id";

export const createSnapshot = ({
  apiKeyId = API_KEY_ID,
  organizationAccess = {
    accessControl: {
      read: false,
      write: false,
    },
  },
  permission = "read",
  workspaceId = WORKSPACE_ID,
}: Readonly<{
  apiKeyId?: string;
  organizationAccess?: unknown;
  permission?: "manage" | "read" | "write" | null;
  workspaceId?: string;
}> = {}) => ({
  apiKeyWorkspaces:
    permission === null
      ? []
      : [
          {
            permission,
            workspaceId,
          },
        ],
  id: apiKeyId,
  organizationAccess,
  organizationId: ORGANIZATION_ID,
});

export const setStableSnapshot = (
  options: Parameters<typeof createSnapshot>[0] = {}
): ReturnType<typeof createSnapshot> => {
  const snapshot = createSnapshot(options);
  mockedPrisma(prisma).apiKey.findMany.mockResolvedValue([snapshot]);
  return snapshot;
};

export const resetApiKeyProjectionMocks = () => {
  vi.clearAllMocks();
  vi.mocked(isAuthzedEnabled).mockReturnValue(true);
  vi.mocked(getAuthzedClient).mockReturnValue(clientMocks as unknown as ReturnType<typeof getAuthzedClient>);
  clientMocks.deleteRelationships.mockResolvedValue(undefined);
  clientMocks.writeRelationships.mockResolvedValue(undefined);
  setStableSnapshot();
};
