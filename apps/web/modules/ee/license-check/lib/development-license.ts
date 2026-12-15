import "server-only";
import { z } from "zod";
import { env } from "@/lib/env";
import { hashString } from "@/lib/hash-string";
import { getInstanceId } from "@/lib/instance";
import { type TProxiedRequestInit, proxyDispatcher } from "@/lib/proxy-dispatcher";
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

const schema = ZEnterpriseLicenseDetails.shape.features;
const getAllFeatures = () =>
  schema.safeParse({
    ...Object.fromEntries(schema.keyof().options.map((key) => [key, true])),
    workspaces: null,
  });

const refused = (status: "invalid_license" | "expired" | "unreachable"): TEnterpriseLicenseResult => ({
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
};
let previous: TEntry | undefined;
let pending: { identity: string; promise: Promise<TEntry> } | undefined;

const refresh = async (licenseKey: string, instanceId: string, identity: string): Promise<TEntry> => {
  const response = await fetch(endpoint, {
    method: "POST",
    body: JSON.stringify({ licenseKey, instanceId }),
    dispatcher: proxyDispatcher,
    headers: { "Content-Type": "application/json" },
    redirect: "manual",
    signal: AbortSignal.timeout(CONFIG.API.TIMEOUT_MS),
  } as TProxiedRequestInit).catch(() => null);
  const retryAt = Date.now() + CONFIG.CACHE.FAILED_FETCH_TTL_MS;
  const deny = (status: "invalid_license" | "expired" | "unreachable") => ({
    identity,
    state: refused(status),
    refreshAt: retryAt,
    validUntil: retryAt,
  });

  if (!response || response.status >= 500 || response.status === 429) {
    if (previous?.identity !== identity || !previous.state.active || Date.now() >= previous.validUntil) {
      return deny("unreachable");
    }
    return {
      ...previous,
      refreshAt: retryAt,
      state: { ...previous.state, status: "unreachable", fallbackLevel: "grace" },
    };
  }

  if (!response.ok) return deny("invalid_license");
  const body: unknown = await response.json().catch(() => null);
  const parsed = z.object({ data: grantSchema }).safeParse(body);
  if (!parsed.success) return deny("invalid_license");
  const { status, expiresAt } = parsed.data.data;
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

  const instanceId = await getInstanceId().catch(() => null);
  if (!instanceId) return refused("unreachable");
  const identity = hashString(JSON.stringify([endpoint, instanceId, licenseKey]));
  if (pending?.identity === identity) return (await pending.promise).state;
  if (
    !fresh &&
    previous?.identity === identity &&
    Date.now() < Math.min(previous.refreshAt, previous.validUntil)
  ) {
    return previous.state;
  }

  const promise = refresh(licenseKey, instanceId, identity);
  pending = { identity, promise };
  try {
    const entry = await promise;
    if (pending?.promise === promise) previous = entry;
    return entry.state;
  } finally {
    if (pending?.promise === promise) pending = undefined;
  }
};

export const checkDevelopmentLicense = ({ fresh = false } = {}) => {
  const key = getDevelopmentKey();
  return key ? check(key, fresh) : null;
};
