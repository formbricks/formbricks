import "server-only";
import { z } from "zod";
import { logger } from "@formbricks/logger";
import { env } from "@/lib/env";
import { hashString } from "@/lib/hash-string";
import { getInstanceId } from "@/lib/instance";
import { type TProxiedRequestInit, proxyDispatcher } from "@/lib/proxy-dispatcher";
import { loggableError } from "@/lib/utils/loggable-error";
import { ZEnterpriseLicenseDetails } from "../types/enterprise-license";
import { getDevelopmentKey } from "./development-key";
import type { TEnterpriseLicenseResult } from "./license";
import { CONFIG, DEFAULT_FEATURES } from "./license-config";
import { getDefaultLicenseServerUrl } from "./license-server-url";

declare const FORMBRICKS_DEVELOPMENT_LICENSES: boolean;

const endpoint = `${getDefaultLicenseServerUrl("staging")}/api/licenses/check`;
const grantSchema = z.strictObject({
  purpose: z.literal("development"),
  featureAccess: z.literal("all"),
  status: z.enum(["active", "expired"]),
  expiresAt: z.iso.datetime(),
});

const featureSchema = ZEnterpriseLicenseDetails.shape.features;
const getAllFeatures = () =>
  featureSchema.safeParse({
    ...Object.fromEntries(featureSchema.keyof().options.map((key) => [key, true])),
    workspaces: null,
  });

const refused = (
  status: "no-license" | "invalid_license" | "expired" | "unreachable"
): TEnterpriseLicenseResult => ({
  active: false,
  features: DEFAULT_FEATURES,
  lastChecked: new Date(),
  isPendingDowngrade: false,
  fallbackLevel: "default",
  status,
});

// A sandbox runs one instance. Keep one process-local entry, never writing a development grant
// to the shared customer cache. A restart, key rotation or new oldest organization needs a live check.
const HOUR = 60 * 60 * 1000;
const OFFLINE_LIMIT = 24 * HOUR;
type TEntry = {
  identity: string;
  state: TEnterpriseLicenseResult;
  refreshAt: number;
  validUntil: number;
  retryAfter?: number;
};
// Next can load separate copies of the license client for pages and API routes. A manual
// recheck must invalidate the grant in both, even when the route has its own module graph.
type TDevelopmentCache = {
  previous?: TEntry;
  pending?: { identity: string; promise: Promise<TEntry> };
};
const shared = globalThis as typeof globalThis & { formbricksDevelopmentLicense?: TDevelopmentCache };
shared.formbricksDevelopmentLicense ??= {};
const cache = shared.formbricksDevelopmentLicense;

const getRetryAfter = (response: Response | null): number => {
  const value = response?.headers.get("Retry-After")?.trim();
  if (!value) return 0;
  if (/^\d+$/.test(value)) {
    const timestamp = Date.now() + Number(value) * 1000;
    return Number.isSafeInteger(timestamp) ? timestamp : 0;
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toUTCString() === value ? timestamp : 0;
};

const request = async (licenseKey: string, instanceId: string) => {
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      body: JSON.stringify({ licenseKey, instanceId }),
      dispatcher: proxyDispatcher,
      headers: { "Content-Type": "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(CONFIG.API.TIMEOUT_MS),
    } as TProxiedRequestInit);
    // A connection can break after the headers arrive. Read the body under
    // the same transport policy, but reject malformed JSON and invalid grants.
    const body: unknown = response.ok ? await response.json() : undefined;
    return { response, grant: z.object({ data: grantSchema }).safeParse(body).data?.data };
  } catch (error) {
    if (
      error instanceof TypeError ||
      (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError"))
    )
      return null;
    logger.error({ error: loggableError(error) }, "Unexpected development license request failure");
    return "failed" as const;
  }
};

const refresh = async (licenseKey: string, instanceId: string, identity: string): Promise<TEntry> => {
  const result = await request(licenseKey, instanceId);
  const retryAt = Date.now() + CONFIG.CACHE.FAILED_FETCH_TTL_MS;
  const deny = (status: "invalid_license" | "expired" | "unreachable") => ({
    identity,
    state: refused(status),
    refreshAt: retryAt,
    validUntil: retryAt,
  });

  if (result === "failed") return deny("invalid_license");
  const response = result?.response ?? null;
  if (!response || response.status >= 500 || response.status === 429 || response.status === 408) {
    const retryAfter = getRetryAfter(response);
    const { previous } = cache;
    if (previous?.identity !== identity || !previous.state.active || Date.now() >= previous.validUntil) {
      return { ...deny("unreachable"), retryAfter };
    }
    return {
      ...previous,
      retryAfter,
      refreshAt: retryAt,
      state: { ...previous.state, status: "unreachable", fallbackLevel: "grace" },
    };
  }

  if (!response.ok) return deny("invalid_license");
  const grant = result?.grant;
  if (!grant) return deny("invalid_license");
  const { status, expiresAt } = grant;
  const now = Date.now();
  const expires = Date.parse(expiresAt);
  if (status !== "active" || expires <= now) return deny("expired");
  const features = getAllFeatures();
  if (!features.success) return deny("invalid_license");
  return {
    identity,
    refreshAt: now + HOUR,
    validUntil: Math.min(now + OFFLINE_LIMIT, expires),
    state: {
      active: true,
      features: features.data,
      lastChecked: new Date(now),
      isPendingDowngrade: false,
      fallbackLevel: "live",
      status: "active",
    },
  };
};

const check = async (licenseKey: string, fresh: boolean): Promise<TEnterpriseLicenseResult> => {
  if (
    typeof FORMBRICKS_DEVELOPMENT_LICENSES === "undefined" ||
    !FORMBRICKS_DEVELOPMENT_LICENSES ||
    process.env.NEXT_PHASE === "phase-production-build" ||
    env.ENVIRONMENT !== "staging" ||
    CONFIG.API.ENDPOINT !== endpoint
  ) {
    return refused("invalid_license");
  }

  let instanceId: string | null;
  try {
    instanceId = await getInstanceId();
  } catch (error) {
    logger.error({ error: loggableError(error) }, "Failed to read the instance ID for a development license");
    return refused("unreachable");
  }
  if (!instanceId) return refused("no-license");
  const identity = hashString(JSON.stringify([endpoint, instanceId, licenseKey]));
  const { previous, pending } = cache;
  if (pending?.identity === identity) return (await pending.promise).state;
  if (previous?.identity === identity) {
    const now = Date.now();
    const throttled = now < (previous.retryAfter ?? 0);
    if (throttled || (!fresh && now < Math.min(previous.refreshAt, previous.validUntil))) {
      return now < previous.validUntil ? previous.state : refused("unreachable");
    }
  }

  const promise = refresh(licenseKey, instanceId, identity);
  cache.pending = { identity, promise };
  try {
    const entry = await promise;
    if (cache.pending?.promise === promise) cache.previous = entry;
    return entry.state;
  } finally {
    if (cache.pending?.promise === promise) cache.pending = undefined;
  }
};

export const checkDevelopmentLicense = ({ fresh = false } = {}) => {
  const key = getDevelopmentKey();
  return key ? check(key, fresh) : null;
};
