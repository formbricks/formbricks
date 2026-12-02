"use client";

import { skipToken, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { type TTwoFactorStatus, twoFactorKeys } from "@/modules/ee/two-factor-auth/lib/query";

const sameStatus = (a: TTwoFactorStatus, b: TTwoFactorStatus) =>
  a.enabled === b.enabled && a.hasPendingSetup === b.hasPendingSetup;

/**
 * The user's 2FA setting. No route reads it, so the server-rendered page seeds it and it is never fetched
 * (`skipToken` as its `queryFn`): the 2FA mutations write each response into it (`updateTwoFactorStatus`).
 *
 * When the page renders again with a different status (a refresh after a change made elsewhere), that
 * status replaces the cached one: the page read it after the change. A re-render with the same props
 * changes nothing, so it never undoes a status a mutation wrote since.
 */
export const useTwoFactorStatus = (pageStatus: TTwoFactorStatus): TTwoFactorStatus => {
  const queryClient = useQueryClient();
  const lastPageStatus = useRef(pageStatus);

  useEffect(() => {
    if (sameStatus(lastPageStatus.current, pageStatus)) return;
    lastPageStatus.current = pageStatus;
    queryClient.setQueryData(twoFactorKeys.status(), pageStatus);
  }, [pageStatus, queryClient]);

  const { data } = useQuery({
    queryKey: twoFactorKeys.status(),
    initialData: pageStatus,
    queryFn: skipToken,
    staleTime: Infinity,
  });
  // Always set (`initialData`); with `skipToken` the types just don't carry that over.
  return data ?? pageStatus;
};
