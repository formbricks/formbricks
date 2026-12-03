"use client";

import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { type TTwoFactorStatus, twoFactorKeys } from "@/modules/ee/two-factor-auth/lib/query";

/**
 * The user's 2FA setting. No route reads it, so the server-rendered page seeds it and it is never fetched
 * (`skipToken` as its `queryFn`): the 2FA mutations write each response into it (`updateTwoFactorStatus`).
 *
 * `readAt` says when the server read `pageStatus`. A new one is a fresh read (a refresh after a change made
 * elsewhere), so its status replaces the cached one, even when it equals the status the page first
 * rendered with: the cache may hold a mutation's answer from before that change. A re-render with the
 * same `readAt` changes nothing, so it never undoes a status a mutation wrote since that read.
 */
export const useTwoFactorStatus = (pageStatus: TTwoFactorStatus, readAt: number): TTwoFactorStatus => {
  const queryClient = useQueryClient();
  const lastReadAt = useRef(readAt);

  useEffect(() => {
    if (lastReadAt.current === readAt) return;
    lastReadAt.current = readAt;
    queryClient.setQueryData(twoFactorKeys.status(), pageStatus);
  }, [readAt, pageStatus, queryClient]);

  const { data } = useQuery({
    queryKey: twoFactorKeys.status(),
    initialData: pageStatus,
    queryFn: skipToken,
    staleTime: Infinity,
  });
  // Always set (`initialData`); with `skipToken` the types just don't carry that over.
  return data ?? pageStatus;
};
