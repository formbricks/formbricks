import { getClientIdHost } from "@/modules/auth/lib/oauth-client-metadata";

/**
 * Whether the consent screen should say that this approval replaces a grant other installations already
 * use (ENG-2395). Every installation of a Client ID Metadata Document client sends the same URL as its
 * client_id, and a grant is kept per user and client_id, so a reconnect from any of them edits the one
 * grant they all share. A self-registered (DCR) client has its own client_id per registration.
 */
export const isSharedGrantReconnect = (clientId: string, hasExistingGrant: boolean): boolean =>
  hasExistingGrant && getClientIdHost(clientId) !== null;
