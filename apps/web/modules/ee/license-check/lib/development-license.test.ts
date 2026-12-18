import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getInstanceId } from "@/lib/instance";
import { ZEnterpriseLicenseDetails } from "../types/enterprise-license";
import { checkDevelopmentLicense } from "./development-license";
import { getEnterpriseLicense } from "./license";

const { env } = vi.hoisted(() => ({
  env: {
    ENVIRONMENT: "staging",
    ENTERPRISE_LICENSE_KEY: "dev_" + "a".repeat(64),
    E2E_TESTING: "1",
    NODE_ENV: "production",
  },
}));

vi.unmock("crypto");
vi.mock("@/lib/env", () => ({ env }));
vi.mock("@/lib/instance", () => ({ getInstanceId: vi.fn() }));
vi.mock("@/lib/constants", () => ({ COMMUNITY_WORKSPACE_LIMIT: 3, E2E_TESTING: true }));
vi.mock("@/lib/cache", () => ({ cache: {} }));

const request = vi.fn();
const instanceId = "1".repeat(64);
const hour = 60 * 60 * 1000;
const grant = (expiresIn = 48 * hour) => ({
  status: "active",
  purpose: "development",
  featureAccess: "all",
  expiresAt: new Date(Date.now() + expiresIn).toISOString(),
});

describe("development license checks", () => {
  let keyIndex = 0;
  beforeEach(() => {
    env.ENTERPRISE_LICENSE_KEY = "dev_" + (++keyIndex).toString(16).padStart(64, "0");
    vi.useFakeTimers();
    vi.stubGlobal("FORMBRICKS_DEVELOPMENT_LICENSES", true);
    vi.stubGlobal("fetch", request);
    vi.mocked(getInstanceId).mockResolvedValue(instanceId);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetAllMocks();
  });

  test("a staging grant enables every boolean and unlimited workspaces even on a CI build", async () => {
    request.mockResolvedValue(Response.json({ data: grant() }));
    const license = await getEnterpriseLicense();
    expect(license.active).toBe(true);
    expect(license.features?.workspaces).toBeNull();
    const booleanFeatures = ZEnterpriseLicenseDetails.shape.features.omit({ workspaces: true });
    for (const key of booleanFeatures.keyof().options) {
      expect(license.features?.[key], key).toBe(true);
    }
    expect(request).toHaveBeenCalledWith(
      "https://staging.ee.formbricks.com/api/licenses/check",
      expect.objectContaining({
        body: JSON.stringify({ licenseKey: env.ENTERPRISE_LICENSE_KEY, instanceId }),
        redirect: "manual",
      })
    );
  });

  test("refreshes hourly and limits offline access to 24 hours after the last live grant", async () => {
    request
      .mockResolvedValueOnce(Response.json({ data: grant() }))
      .mockRejectedValue(new TypeError("offline"));
    expect((await getEnterpriseLicense()).active).toBe(true);
    vi.advanceTimersByTime(hour - 1);
    expect((await getEnterpriseLicense()).status).toBe("active");
    expect(request).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(await getEnterpriseLicense()).toMatchObject({ active: true, status: "unreachable" });
    vi.advanceTimersByTime(23 * hour);
    expect((await getEnterpriseLicense()).active).toBe(false);
  });

  test("a dropped response body preserves offline access only until the original expiry", async () => {
    const dropped = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new TypeError("terminated"));
        },
      })
    );
    request
      .mockResolvedValueOnce(Response.json({ data: grant(2 * hour) }))
      .mockResolvedValueOnce(dropped)
      .mockRejectedValue(new TypeError("offline"));
    expect((await getEnterpriseLicense()).active).toBe(true);
    vi.advanceTimersByTime(hour);
    expect(await getEnterpriseLicense()).toMatchObject({ active: true, status: "unreachable" });
    vi.advanceTimersByTime(hour);
    expect((await getEnterpriseLicense()).active).toBe(false);
  });

  test("release builds and production never send the key, even with a cached staging grant", async () => {
    request.mockResolvedValueOnce(Response.json({ data: grant() }));
    expect((await getEnterpriseLicense()).active).toBe(true);
    vi.stubGlobal("FORMBRICKS_DEVELOPMENT_LICENSES", false);
    expect((await getEnterpriseLicense()).active).toBe(false);
    vi.stubGlobal("FORMBRICKS_DEVELOPMENT_LICENSES", true);
    env.ENVIRONMENT = "production";
    try {
      expect((await getEnterpriseLicense()).active).toBe(false);
      expect(request).toHaveBeenCalledTimes(1);
    } finally {
      env.ENVIRONMENT = "staging";
    }
  });

  test("the build phase never contacts staging", async () => {
    vi.stubEnv("NEXT_PHASE", "phase-production-build");
    request.mockResolvedValue(Response.json({ data: grant() }));
    expect((await getEnterpriseLicense()).active).toBe(false);
    expect(request).not.toHaveBeenCalled();
  });

  test("a second instance cannot reuse the first grant while offline", async () => {
    request
      .mockResolvedValueOnce(Response.json({ data: grant() }))
      .mockRejectedValue(new TypeError("offline"));
    expect((await getEnterpriseLicense()).active).toBe(true);
    vi.mocked(getInstanceId).mockResolvedValue("2".repeat(64));
    expect((await getEnterpriseLicense()).active).toBe(false);
    expect(request).toHaveBeenCalledTimes(2);
  });

  test("an expiry within the first hour also ends offline access", async () => {
    request
      .mockResolvedValueOnce(Response.json({ data: grant(5000) }))
      .mockRejectedValue(new TypeError("offline"));
    expect((await getEnterpriseLicense()).active).toBe(true);
    vi.advanceTimersByTime(5000);
    expect((await getEnterpriseLicense()).active).toBe(false);
  });

  test.each([
    ["revoked", new Response(null, { status: 400 })],
    ["redirect", new Response(null, { status: 307 })],
    ["expired", Response.json({ data: { ...grant(), status: "expired" } })],
    ["stale", Response.json({ data: grant(-1) })],
    ["malformed", new Response("html")],
    ["wrong purpose", Response.json({ data: { ...grant(), purpose: "customer" } })],
    ["missing feature policy", Response.json({ data: { ...grant(), featureAccess: undefined } })],
    ["invalid expiry", Response.json({ data: { ...grant(), expiresAt: "never" } })],
  ])("a %s answer on recheck clears the grant, including grace", async (_, refusal) => {
    request
      .mockResolvedValueOnce(Response.json({ data: grant() }))
      .mockResolvedValueOnce(refusal)
      .mockRejectedValue(new TypeError("offline"));
    expect((await getEnterpriseLicense()).active).toBe(true);
    expect(await checkDevelopmentLicense({ fresh: true })).toMatchObject({ active: false });
    vi.advanceTimersByTime(hour);
    expect((await getEnterpriseLicense()).active).toBe(false);
  });

  test.each([429, 503])("honours Retry-After on HTTP %i without extending access", async (status) => {
    const until = Date.now() + 2 * hour;
    request
      .mockResolvedValueOnce(Response.json({ data: grant(hour + 1000) }))
      .mockResolvedValueOnce(
        new Response(null, {
          status,
          headers: { "Retry-After": status === 429 ? "3600" : new Date(until).toUTCString() },
        })
      )
      .mockResolvedValueOnce(Response.json({ data: grant() }));
    expect((await getEnterpriseLicense()).active).toBe(true);
    vi.advanceTimersByTime(hour);
    expect((await getEnterpriseLicense()).active).toBe(true);
    vi.advanceTimersByTime(600000);
    expect((await getEnterpriseLicense()).active).toBe(false);
    expect(await checkDevelopmentLicense({ fresh: true })).toMatchObject({ active: false });
    expect(request).toHaveBeenCalledTimes(2);
    vi.setSystemTime(until);
    expect((await getEnterpriseLicense()).active).toBe(true);
  });

  test("unexpected fetch failures end access instead of entering offline grace", async () => {
    request
      .mockResolvedValueOnce(Response.json({ data: grant() }))
      .mockRejectedValue(new Error("unexpected"));
    expect((await getEnterpriseLicense()).active).toBe(true);
    vi.advanceTimersByTime(hour);
    expect((await getEnterpriseLicense()).active).toBe(false);
  });

  test("a missing organization or failed instance lookup never makes an unbound request", async () => {
    vi.mocked(getInstanceId).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("db"));
    expect(await getEnterpriseLicense()).toMatchObject({ active: false, status: "no-license" });
    expect(await getEnterpriseLicense()).toMatchObject({ active: false, status: "unreachable" });
    expect(request).not.toHaveBeenCalled();
  });
});
