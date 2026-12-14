import {
  API_KEY_ID,
  prisma,
  reconcileApiKeyRelationships,
  resetApiKeyProjectionMocks,
} from "./__mocks__/api-key-fixtures";
import { beforeEach, expect, test, vi } from "vitest";

beforeEach(resetApiKeyProjectionMocks);

test("reads only authorization-bearing API key fields", async () => {
  await reconcileApiKeyRelationships({ apiKeyIds: [API_KEY_ID] });

  expect(prisma.apiKey.findMany).toHaveBeenCalledWith({
    where: {
      id: {
        in: [API_KEY_ID],
      },
    },
    select: {
      apiKeyWorkspaces: {
        select: {
          permission: true,
          workspaceId: true,
        },
        orderBy: {
          workspaceId: "asc",
        },
      },
      id: true,
      organizationAccess: true,
      organizationId: true,
    },
    orderBy: {
      id: "asc",
    },
  });

  const serializedQuery = JSON.stringify(vi.mocked(prisma.apiKey.findMany).mock.calls[0]);
  expect(serializedQuery).not.toContain("hashedKey");
  expect(serializedQuery).not.toContain("lookupHash");
  expect(serializedQuery).not.toContain("lastUsedAt");
  expect(serializedQuery).not.toContain("createdBy");
});
