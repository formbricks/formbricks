import { beforeEach, vi } from "vitest";
import type { TAuthzedResourceLookupClient } from "@/lib/authzed/client";

export const batch = vi.fn<TAuthzedResourceLookupClient["checkPermissionBatch"]>();
export const freshness = vi.fn();
export const readiness = vi.fn();
export const decisionMetric = vi.fn();
vi.mock("@/lib/authzed/client", () => ({ getAuthzedClient: () => ({ checkPermissionBatch: batch }) }));
vi.mock("@/lib/authzed/outbox-freshness", () => ({ assertAuthzedProjectionFreshness: freshness }));
vi.mock("@/lib/authzed/scope-readiness", () => ({ isSurveyVisibilityReady: readiness }));
vi.mock("../context", () => ({
  getAuthorizationSurface: () => "unscoped",
  recordAuthorizationCheckIssued: vi.fn(),
}));
vi.mock("../metrics", () => ({ recordAuthorizationDecision: decisionMetric }));

beforeEach(() => {
  batch.mockReset().mockImplementation((checks) => Promise.resolve(checks.map(() => true)));
  freshness.mockReset().mockResolvedValue(undefined);
  readiness.mockReset().mockResolvedValue(false);
  decisionMetric.mockReset();
});
