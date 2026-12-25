import { hasOwn } from "@/lib/common/has-own";

/*
 * Saved data only gains fields (spec section 4, ENG-7625 #7). A bundled older SDK Core and a downloaded
 * newer one can take turns on the same saved data, so SDK Core keeps every field it doesn't know when it
 * saves. There's no version number.
 *
 * Only the levels SDK Core owns are checked. `workspace.data` and everything below it is what the server
 * sent, replaced whole on every fetch. A field SDK Core knows is never brought back from the previous value:
 * when SDK Core drops it (logout drops `user.data.language`), it stays dropped.
 *
 * Unknown fields under `user` stay only while the user does (same `userId`, anonymous counting as one);
 * logout and a user switch drop them. So a newer copy must keep user-scoped data under `user`.
 */

interface TLevel {
  known: readonly string[];
  nested?: Readonly<Record<string, TLevel>>;
}

const SAVED_DATA: TLevel = {
  known: ["workspaceId", "appUrl", "workspace", "targeting", "user", "filteredSurveys", "status"],
  nested: {
    // `serverTime` and `clockOffset` are the web build's.
    workspace: { known: ["expiresAt", "data", "serverTime", "clockOffset"] },
    targeting: { known: ["expiresAt", "data", "serverTime", "clockOffset"] },
    user: {
      known: ["expiresAt", "data"],
      nested: {
        data: {
          known: [
            "userId",
            "contactId",
            "segments",
            "displays",
            "responses",
            "lastDisplayAt",
            "language",
            "responsesInProgress",
          ],
        },
      },
    },
    status: { known: ["value", "expiresAt"] },
  },
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const keepUnknown = (previous: unknown, next: unknown, level: TLevel): unknown => {
  if (!isRecord(next)) return next;
  const merged: Record<string, unknown> = { ...next };
  const before = isRecord(previous) ? previous : {};

  for (const [key, value] of Object.entries(before)) {
    if (!level.known.includes(key) && !hasOwn(merged, key)) merged[key] = value;
  }
  for (const [key, nestedLevel] of Object.entries(level.nested ?? {})) {
    if (hasOwn(merged, key)) merged[key] = keepUnknown(before[key], merged[key], nestedLevel);
  }
  return merged;
};

// Optional chaining never throws on a primitive, so unchecked JSON is fine here.
const userIdOf = (saved: unknown): unknown =>
  (saved as { user?: { data?: { userId?: unknown } } } | null)?.user?.data?.userId ?? null;

/** `next` with every field from `previous` this SDK Core doesn't know added back. */
export const keepUnknownFields = (previous: unknown, next: unknown): unknown => {
  // Another user's unknown fields must not follow the next one.
  const kept =
    isRecord(previous) && userIdOf(previous) !== userIdOf(next) ? { ...previous, user: null } : previous;
  return keepUnknown(kept, next, SAVED_DATA);
};
