import type { ApiKeyPermission } from "@formbricks/database/prisma";
import type { TOrganizationAccess } from "@formbricks/types/api-key";

/**
 * An API key as the settings page shows it. Never the secret or its hashes: the plaintext key exists only
 * in the create response, once (`TCreatedApiKeyResource`), and the stored hashes never leave the server.
 */
export type TApiKeyResource = {
  id: string;
  label: string;
  createdAt: string;
  /** When the key last authenticated a request, at most 30 seconds stale; null if it never has. */
  lastUsedAt: string | null;
  /**
   * Who created the key, by name. `isMember` is false once they have left the organization; the key keeps
   * working, since it belongs to the organization. Null for keys migrated from the legacy table and once
   * the creator's account is deleted.
   */
  creator: { name: string; isMember: boolean } | null;
  organizationAccess: TOrganizationAccess;
  apiKeyWorkspaces: { workspaceId: string; permission: ApiKeyPermission }[];
};

export type TCreatedApiKeyResource = TApiKeyResource & {
  /** The plaintext key. Returned by the create call only; it can't be read back afterwards. */
  apiKey: string;
};

type TApiKeyRow = {
  id: string;
  label: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  /** `memberships` holds the creator's membership of the key's organization, if any. */
  creator: { name: string; memberships: unknown[] } | null;
  organizationAccess: unknown;
  apiKeyWorkspaces: { workspaceId: string; permission: ApiKeyPermission }[];
};

export const serializeApiKey = (apiKey: TApiKeyRow): TApiKeyResource => ({
  id: apiKey.id,
  label: apiKey.label,
  createdAt: apiKey.createdAt.toISOString(),
  lastUsedAt: apiKey.lastUsedAt?.toISOString() ?? null,
  creator: apiKey.creator
    ? { name: apiKey.creator.name, isMember: apiKey.creator.memberships.length > 0 }
    : null,
  organizationAccess: apiKey.organizationAccess as TOrganizationAccess,
  apiKeyWorkspaces: apiKey.apiKeyWorkspaces.map(({ workspaceId, permission }) => ({
    workspaceId,
    permission,
  })),
});
