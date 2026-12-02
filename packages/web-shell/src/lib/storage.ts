import { STORAGE_KEY } from "@/lib/constants";
import { log } from "@/lib/logger";

/*
 * The web shell saves the workspace unfiltered: the server applies the Old SDK rule only to a request
 * without `?sdk=`. The old JS Core reuses a saved workspace that hasn't expired and fails on a display
 * option it doesn't know, so the web shell saves `workspace.expiresAt` as long past, which makes the old
 * JS Core refetch, and keeps the real expiry in a field only the web shell reads (ADR 0067). SDK Core
 * never sees either: the swap happens here, on the way in and out of storage.
 */
const EXPIRED = "1970-01-01T00:00:00.000Z";
const REAL_EXPIRY = "webShellExpiresAt";

type TRecord = Record<string, unknown>;

/** `value` with its workspace passed through `change`, or as it is when it isn't saved data with one. */
const withWorkspace = (value: string, change: (workspace: TRecord) => TRecord): string => {
  try {
    const saved = JSON.parse(value) as TRecord | null;
    const workspace = saved?.workspace;
    if (typeof workspace !== "object" || workspace === null || Array.isArray(workspace)) return value;
    return JSON.stringify({ ...saved, workspace: change(workspace as TRecord) });
  } catch {
    return value;
  }
};

/** What goes into storage: the workspace expired for the old JS Core, its real expiry kept aside. */
export const toStoredValue = (value: string): string =>
  withWorkspace(value, ({ expiresAt, ...workspace }) => ({
    ...workspace,
    expiresAt: EXPIRED,
    [REAL_EXPIRY]: expiresAt,
  }));

/**
 * What SDK Core gets: the real expiry back while `workspace.expiresAt` is still the web shell's marker.
 * Otherwise the old JS Core refreshed and saved since, and its expiry stands.
 */
export const fromStoredValue = (value: string): string =>
  withWorkspace(value, ({ [REAL_EXPIRY]: realExpiry, ...workspace }) =>
    workspace.expiresAt === EXPIRED && realExpiry !== undefined
      ? { ...workspace, expiresAt: realExpiry }
      : workspace
  );

/**
 * The saved data, under the key the old JS Core uses, in the same shape, so a site can switch scripts
 * either way and lose nothing (ADR 0067). SDK Core owns the value; the shell only reads it once, at start,
 * and applies `storage.save` / `storage.remove` in order. Blocked storage (a private window, a sandboxed
 * iframe) is read as "nothing saved", and a failed write is logged.
 */
export const readSaved = (): string | null => {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    return value === null ? null : fromStoredValue(value);
  } catch {
    return null;
  }
};

export const writeSaved = (value: string): void => {
  try {
    localStorage.setItem(STORAGE_KEY, toStoredValue(value));
  } catch (error) {
    log("error", `Could not save the SDK's state: ${String(error)}`);
  }
};

export const removeSaved = (): void => {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (error) {
    log("error", `Could not remove the SDK's saved state: ${String(error)}`);
  }
};
