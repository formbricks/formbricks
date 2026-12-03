"use client";

import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import {
  type TCachedTwoFactorStatus,
  type TTwoFactorStatus,
  twoFactorKeys,
} from "@/modules/ee/two-factor-auth/lib/query";

/**
 * The user's 2FA setting. No route reads it, so the server-rendered page seeds it and it is never fetched
 * (`skipToken` as its `queryFn`): the 2FA mutations write each response into it (`updateTwoFactorStatus`).
 *
 * `readAt` says when the server read `pageStatus`, and the entry keeps the `readAt` it was last seeded
 * from. A newer one is a fresh read (a refresh after a change made elsewhere, or the page mounted again),
 * so its status replaces the cached one, even when it equals the status the page first rendered with: the
 * cache may hold a mutation's answer from before that change. The same or an older `readAt` changes
 * nothing, so it never undoes a status a mutation wrote since that read.
 */
export const useTwoFactorStatus = (pageStatus: TTwoFactorStatus, readAt: number): TTwoFactorStatus => {
  const queryClient = useQueryClient();
  const seed: TCachedTwoFactorStatus = { ...pageStatus, readAt };

  const { data } = useQuery({
    queryKey: twoFactorKeys.status(),
    initialData: seed,
    queryFn: skipToken,
    staleTime: Infinity,
  });
  // Always set (`initialData`); with `skipToken` the types just don't carry that over.
  const cached = data ?? seed;
  const isFreshRead = readAt > cached.readAt;

  useEffect(() => {
    if (!isFreshRead) return;
    queryClient.setQueryData<TCachedTwoFactorStatus>(twoFactorKeys.status(), (current) =>
      current && current.readAt >= readAt ? current : { ...pageStatus, readAt }
    );
  }, [isFreshRead, readAt, pageStatus, queryClient]);

  // A fresh read shows at once, not one render after the effect writes it.
  const { enabled, hasPendingSetup } = isFreshRead ? pageStatus : cached;
  return { enabled, hasPendingSetup };
};
