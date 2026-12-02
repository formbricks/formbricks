"use client";

import { useQuery } from "@tanstack/react-query";
import { type TTwoFactorStatus, twoFactorKeys } from "@/modules/ee/two-factor-auth/lib/query";

/**
 * The user's 2FA setting. No route reads it, so the server-rendered page seeds it and it is never fetched
 * (no `queryFn`, disabled): the 2FA mutations write each response into it (`updateTwoFactorStatus`), and a
 * reload seeds it again from the page.
 */
export const useTwoFactorStatus = (initialStatus: TTwoFactorStatus): TTwoFactorStatus =>
  useQuery({
    queryKey: twoFactorKeys.status(),
    initialData: initialStatus,
    staleTime: Infinity,
    enabled: false,
  }).data;
