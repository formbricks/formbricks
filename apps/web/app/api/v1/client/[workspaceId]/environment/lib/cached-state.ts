import "server-only";
import { type CacheKey, ErrorCode } from "@formbricks/cache";
import { logger } from "@formbricks/logger";
import { cache } from "@/lib/cache";
import { loggableError } from "@/lib/utils/loggable-error";
import { getRememberedClientWorkspaceId, resolveClientApiIds } from "@/lib/utils/resolve-client-id";

/**
 * The read path the SDK payloads share (the environment state and the Targeting list): Redis first,
 * concurrent misses coalesced into one load, and a small per-process fallback while Redis is down.
 * Entries are keyed by their cache key, so both payloads share one memory bound.
 */

/**
 * The `Cache-Control` of the SDK payloads (`/environment`, the Targeting list, one survey), in step with
 * their 60 s Redis cache: 60 s in the browser and at Cloudflare, and 60 s of stale serving while one
 * revalidates and when the origin errors.
 */
export const SDK_PAYLOAD_CACHE_CONTROL =
  "public, s-maxage=60, max-age=60, stale-while-revalidate=60, stale-if-error=60";

type OutageEntry = { value: unknown; expiresAt: number; bytes: number };

const OUTAGE_TTL_MS = 10_000;
const MAX_OUTAGE_ENTRIES = 100;
const MAX_OUTAGE_BYTES = 16 * 1024 * 1024;
const MAX_ENTRY_BYTES = 1024 * 1024;
const outageEntries = new Map<string, OutageEntry>();
const outageLoads = new Map<string, Promise<unknown>>();
let outageBytes = 0;

/**
 * Most loads one process coalesces per map (ENG-3762). An entry lives only until its load settles, so
 * this takes far more distinct workspaces loading at once than real traffic produces; past it a load
 * runs on its own, as before coalescing.
 */
const MAX_COALESCED_LOADS = 10_000;

/** The loads running in this process while Redis is healthy, by cache key (ENG-3762). */
const healthyLoads = new Map<string, Promise<unknown>>();

/**
 * Runs `load`, or joins the one already running for the key in this process, so the requests that miss
 * together load the state once. Joining requests share its outcome as it is, the same object or the
 * same error: the load depends on the key alone, and the routes only read the state. Coalescing is
 * process-local, so a key's expiry costs one load per replica.
 */
const coalesceLoad = async <T>(
  loads: Map<string, Promise<unknown>>,
  key: string,
  load: () => Promise<T>
): Promise<T> => {
  const pending = loads.get(key);
  if (pending) return pending as Promise<T>;
  if (loads.size >= MAX_COALESCED_LOADS) return load();

  const loading = load();
  loads.set(key, loading);
  try {
    return await loading;
  } finally {
    loads.delete(key);
  }
};

const forgetOutageEntry = (key: string): void => {
  const entry = outageEntries.get(key);
  if (!entry) return;
  outageEntries.delete(key);
  outageBytes -= entry.bytes;
};

/** A small per-process fallback; healthy Redis requests never read from it. */
const loadDuringRedisOutage = async <T>(key: string, load: () => Promise<T>): Promise<T> => {
  const now = Date.now();
  const entry = outageEntries.get(key);
  if (entry) {
    forgetOutageEntry(key);
    if (entry.expiresAt > now) {
      outageEntries.set(key, entry);
      outageBytes += entry.bytes;
      return entry.value as T;
    }
  }

  return coalesceLoad(outageLoads, key, async () => {
    const value = await load();
    let bytes: number;
    try {
      bytes = JSON.stringify(value).length * 2;
    } catch {
      return value;
    }
    if (bytes <= MAX_ENTRY_BYTES) {
      // Past the coalescing cap, two loads of one key can both get here: replace, never double-count.
      forgetOutageEntry(key);
      const insertedAt = Date.now();
      for (const [cachedKey, cached] of outageEntries) {
        if (cached.expiresAt <= insertedAt) forgetOutageEntry(cachedKey);
      }
      while (
        outageEntries.size >= MAX_OUTAGE_ENTRIES ||
        // eslint-disable-next-line no-unmodified-loop-condition -- forgetOutageEntry lowers outageBytes, which the rule cannot see through the call
        (outageEntries.size > 0 && outageBytes + bytes > MAX_OUTAGE_BYTES)
      ) {
        const oldest = outageEntries.keys().next().value;
        if (!oldest) break;
        forgetOutageEntry(oldest);
      }
      outageEntries.set(key, { value, expiresAt: Date.now() + OUTAGE_TTL_MS, bytes });
      outageBytes += bytes;
    }
    return value;
  });
};

/** Reads `key` from Redis, else loads it and caches it for `ttlMs`, with a bounded local fallback during Redis outages. */
export const readCachedState = async <T extends NonNullable<unknown>>(
  key: CacheKey,
  load: () => Promise<T>,
  ttlMs: number
): Promise<T> => {
  try {
    const cached = await cache.get<T>(key);
    if (cached.ok) {
      forgetOutageEntry(key);
      if (cached.data !== null) return cached.data;
    }
    if (
      !cached.ok &&
      (cached.error.code === ErrorCode.RedisConnectionError ||
        cached.error.code === ErrorCode.RedisOperationError)
    ) {
      return loadDuringRedisOutage(key, load);
    }
  } catch (error) {
    logger.debug(loggableError(error), "Workspace state cache read threw; using outage fallback");
    return loadDuringRedisOutage(key, load);
  }

  return coalesceLoad(healthyLoads, key, async () => {
    const fresh = await load();
    try {
      await cache.set(key, fresh, ttlMs);
    } catch (error) {
      // The data is already fresh, so the request still succeeds without the write.
      logger.error(loggableError(error), "Workspace state cache write threw");
    }
    return fresh;
  });
};

/**
 * A client route's cached payload for `id` (a workspace id or a legacy environment id), or null when no
 * workspace has that id (ENG-3703).
 *
 * When this process has resolved `id` before and the payload is in Redis, it is served without the
 * workspace lookup: a warm request costs one Redis read and no database query. Otherwise `id` is resolved
 * against the database and the payload read or built through `load`, as before. Deleting a workspace
 * clears its payloads (`invalidateWorkspaceStates`), so the next request for it misses here, goes
 * through the lookup and gets its 404. No authorization rests on this: the payload is public, and keyed
 * by the workspace the id resolved to.
 */
export const readClientPayload = async <T extends NonNullable<unknown>>(
  id: string,
  keyFor: (workspaceId: string) => CacheKey,
  load: (workspaceId: string) => Promise<T>
): Promise<{ workspaceId: string; payload: T } | null> => {
  const rememberedWorkspaceId = getRememberedClientWorkspaceId(id);
  if (rememberedWorkspaceId) {
    try {
      const key = keyFor(rememberedWorkspaceId);
      const cached = await cache.get<T>(key);
      if (cached.ok) {
        // As in `readCachedState`: a healthy Redis read retires the outage copy, so a later outage
        // never serves a payload older than one already served.
        forgetOutageEntry(key);
        if (cached.data !== null) return { workspaceId: rememberedWorkspaceId, payload: cached.data };
      }
    } catch (error) {
      // `load` below reads Redis again and has the outage fallback.
      logger.debug(loggableError(error), "Warm client payload read threw; resolving the id");
    }
  }

  const resolved = await resolveClientApiIds(id);
  if (!resolved) return null;
  return { workspaceId: resolved.workspaceId, payload: await load(resolved.workspaceId) };
};
