"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { TAuthorizedMcpClientList } from "@/app/api/internal/mcp-grants/lib/serializers";
import { revokeMcpGrant } from "../lib/api-client";
import { authorizedMcpClientKeys } from "../lib/query";

/**
 * Revoke: ends a client's grant, consent and tokens, then refreshes the list. Works for a client
 * authorized without the consent screen (`skipConsent`), which has a grant and no consent.
 *
 * The list is refreshed when the revoke settles, failed or not: the client gives up after 15 s
 * (`api-client.ts`), while the server, waiting behind a reconciling pass, can still commit the revoke.
 */
export const useRevokeMcpGrant = () => {
  const queryClient = useQueryClient();
  const queryKey = authorizedMcpClientKeys.list();
  return useMutation({
    // A paused offline mutation would lock the confirmation dialog until the browser reconnects.
    networkMode: "always",
    mutationFn: (clientId: string) => revokeMcpGrant(clientId),
    onSuccess: (_, clientId) => {
      queryClient.setQueryData<TAuthorizedMcpClientList>(queryKey, (list) =>
        list ? { ...list, clients: list.clients.filter((client) => client.clientId !== clientId) } : list
      );
    },
    onSettled: () => {
      // Close the dialog and report the result even if the list takes longer to refresh.
      void queryClient.invalidateQueries({ queryKey });
    },
  });
};
