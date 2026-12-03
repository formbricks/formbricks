import type { QueryClient } from "@tanstack/react-query";

/** The user's 2FA setting as the server last said it. */
export type TTwoFactorStatus = {
  enabled: boolean;
  /** A setup was started and never confirmed. */
  hasPendingSetup: boolean;
};

/** The status entry: the status, and when the server read the page status it was last seeded from. */
export type TCachedTwoFactorStatus = TTwoFactorStatus & { readAt: number };

export const twoFactorKeys = {
  all: ["two-factor"] as const,
  status: () => [...twoFactorKeys.all, "status"] as const,
};

/**
 * Writes what a 2FA response proved into the status entry, keeping the fields it said nothing about (its
 * `readAt` included). No entry, no write: the status is seeded from the page, and a response can't stand in
 * for the whole of it.
 */
export const updateTwoFactorStatus = (queryClient: QueryClient, change: Partial<TTwoFactorStatus>): void => {
  queryClient.setQueryData<TCachedTwoFactorStatus>(twoFactorKeys.status(), (current) =>
    current ? { ...current, ...change } : current
  );
};
