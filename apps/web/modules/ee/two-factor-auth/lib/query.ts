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
 * second: every page read stamped before the change is older. `null` without a readable header: the
 * browser's clock isn't the server's, so it can't stand in.
 */
export const answeredAt = (response: Response): number | null => {
  const date = Date.parse(response.headers.get("Date") ?? "");
  return Number.isNaN(date) ? null : date + 999;
};

/**
 * Writes what a 2FA response proved into the status entry, keeping the fields it said nothing about. The
 * entry's `readAt` moves up to when the server answered (`answeredAt`), so a page read from before the
 * change, delivered late (a prefetched render, say), is older and can't put the old status back. The same
 * ordering holds the other way: a response answered before the entry's `readAt` is older than the status
 * it holds (a page read after the change), so it writes nothing. No entry, no write either: the status is
 * seeded from the page, and a response can't stand in for the whole of it. When the time the server answered
 * is unknown (`null`), the change is the newest thing this client knows of, so it is written, and `readAt`
 * stays as it was.
 */
export const updateTwoFactorStatus = (
  queryClient: QueryClient,
  change: Partial<TTwoFactorStatus>,
  answeredAtMs: number | null
): void => {
  queryClient.setQueryData<TCachedTwoFactorStatus>(twoFactorKeys.status(), (current) => {
    if (!current) return current;
    if (answeredAtMs === null) return { ...current, ...change };
    return answeredAtMs >= current.readAt ? { ...current, ...change, readAt: answeredAtMs } : current;
  });
};
