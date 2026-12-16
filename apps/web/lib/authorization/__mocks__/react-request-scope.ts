import * as React from "react";

/**
 * Installs one React request scope the way Next.js does around a render, for tests in the `rsc` Vitest
 * project. React's `cache` reads `ReactSharedInternals.A` and calls `getCacheForType` on it, and that is
 * the entire contract Next.js satisfies per request, so React's REAL `cache` runs against it — what is
 * substituted is the request boundary, not the behaviour under test.
 */
const reactServerInternals = (
  React as unknown as {
    __SERVER_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { A: unknown };
  }
).__SERVER_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

/** Starts a new React request scope; anything `cache()`d in an earlier one is gone. */
export const enterRequestScope = (): void => {
  const roots = new Map<() => unknown, unknown>();
  reactServerInternals.A = {
    getCacheForType<T>(resourceType: () => T): T {
      if (!roots.has(resourceType)) roots.set(resourceType, resourceType());
      return roots.get(resourceType) as T;
    },
  };
};

/** Leaves every request scope: `cache()` stops memoizing, as in a script or a route handler. */
export const leaveRequestScope = (): void => {
  reactServerInternals.A = null;
};
