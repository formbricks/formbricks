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
 * When the server answered, on the clock the page stamps its reads with: the response's `Date` header,
 * written once the change committed. It has whole seconds, so this is the last millisecond of that
 * second: every page read stamped before the change is older. Without the header (a proxy dropped it),
 * the browser's clock stands in.
 */
export const answeredAt = (response: Response, now: number = Date.now()): number => {
  const date = Date.parse(response.headers.get("Date") ?? "");
  return Number.isNaN(date) ? now : date + 999;
};

/**
 * Writes what a 2FA response proved into the status entry, keeping the fields it said nothing about. The
 * entry's `readAt` moves up to when the server answered (`answeredAt`), so a page read from before the
 * change, delivered late (a prefetched render, say), is older and can't put the old status back. The same
 * ordering holds the other way: a response answered before the entry's `readAt` is older than the status
 * it holds (a page read after the change), so it writes nothing. No entry, no write either: the status is
 * seeded from the page, and a response can't stand in for the whole of it.
 */
export const updateTwoFactorStatus = (
  queryClient: QueryClient,
  change: Partial<TTwoFactorStatus>,
  answeredAtMs: number
): void => {
  queryClient.setQueryData<TCachedTwoFactorStatus>(twoFactorKeys.status(), (current) =>
    current && answeredAtMs >= current.readAt ? { ...current, ...change, readAt: answeredAtMs } : current
  );
};
