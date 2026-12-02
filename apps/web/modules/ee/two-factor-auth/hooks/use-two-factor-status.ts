"use client";

import { useQuery } from "@tanstack/react-query";
import { type TTwoFactorStatus, twoFactorKeys } from "@/modules/ee/two-factor-auth/lib/query";

/**
 * The user's 2FA setting. No route reads it, so the server-rendered page seeds it and it is never fetched
 * (no `queryFn`, disabled): the 2FA mutations write each response into it (`updateTwoFactorStatus`), and a
 * full reload seeds it again from the page. New props on a mounted page don't replace it; a change made
 * elsewhere shows once a request here answers 409 and its banner writes the real state.
 */
export const useTwoFactorStatus = (initialStatus: TTwoFactorStatus): TTwoFactorStatus =>
  useQuery({
    queryKey: twoFactorKeys.status(),
    initialData: initialStatus,
    staleTime: Infinity,
    enabled: false,
  }).data;
