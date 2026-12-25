import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { SAME_ORIGIN_HEADERS, readJson } from "@/app/api/v3/lib/test-utils";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import { POST } from "./route";

const mocks = vi.hoisted(() => ({
  constants: { IS_FORMBRICKS_CLOUD: false },
  env: { ENVIRONMENT: "staging", ENTERPRISE_LICENSE_KEY: "" },
  getInstanceId: vi.fn(),
  can: vi.fn(),
  getSession: vi.fn(),
  getOrganizationIdFromWorkspaceId: vi.fn(),
  applyRateLimit: vi.fn(),
  clearLicenseCache: vi.fn(),
  fetchLicenseFresh: vi.fn(),
  computeFreshLicenseState: vi.fn(),
  handleLicenseRejection: vi.fn(),
  cacheSet: vi.fn(),
}));

vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  get IS_FORMBRICKS_CLOUD() {
    return mocks.constants.IS_FORMBRICKS_CLOUD;
  },
}));
vi.mock("@/lib/env", async (importOriginal) => {
  const { env } = await importOriginal<typeof import("@/lib/env")>();
  return {
    env: {
      ...env,
      ENVIRONMENT: "staging",
      get ENTERPRISE_LICENSE_KEY() {
        return mocks.env.ENTERPRISE_LICENSE_KEY;
      },
    },
  };
});
vi.mock("@/lib/instance", () => ({ getInstanceId: mocks.getInstanceId }));
vi.mock("@/lib/authorization", () => ({ can: mocks.can }));
vi.mock("@/lib/utils/helper", () => ({
  getOrganizationIdFromWorkspaceId: mocks.getOrganizationIdFromWorkspaceId,
}));
vi.mock("@/lib/cache", () => ({ cache: { set: mocks.cacheSet } }));
vi.mock("@/modules/ee/license-check/lib/license", () => {
  class LicenseApiError extends Error {
    constructor(
      message: string,
      public readonly status: number
    ) {
      super(message);
    }
  }
  return {
    FAILED_FETCH_TTL_MS: 1,
    FETCH_LICENSE_TTL_MS: 2,
    LicenseApiError,
    clearLicenseCache: mocks.clearLicenseCache,
    computeFreshLicenseState: mocks.computeFreshLicenseState,
    fetchLicenseFresh: mocks.fetchLicenseFresh,
    getCacheKeys: () => ({ FETCH_LICENSE_CACHE_KEY: "license-key" }),
    handleLicenseRejection: mocks.handleLicenseRejection,
  };
});
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

const { LicenseApiError } = await import("@/modules/ee/license-check/lib/license");

const USER_ID = "cluser1111111111111111111";
const ORG_ID = "clorg11111111111111111111";
const WORKSPACE_ID = "clwork1111111111111111111";

const recheck = () =>
  POST(
    new NextRequest(`http://localhost/api/internal/license-checks?workspaceId=${WORKSPACE_ID}`, {
      method: "POST",
      headers: SAME_ORIGIN_HEADERS,
    }),
    { params: Promise.resolve({}) }
  );

beforeEach(() => {
  vi.clearAllMocks();
  mocks.constants.IS_FORMBRICKS_CLOUD = false;
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.can.mockResolvedValue(true);
  mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue(ORG_ID);
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.fetchLicenseFresh.mockResolvedValue({ status: "active" });
  mocks.computeFreshLicenseState.mockResolvedValue({ active: true, status: "active" });
});

describe("POST /api/internal/license-checks", () => {
  test("fetches the license fresh for an owner or manager, caches it and answers its state", async () => {
    const response = await recheck();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ active: true, status: "active" });
    expect(mocks.applyRateLimit).toHaveBeenCalledWith(rateLimitConfigs.actions.licenseRecheck, USER_ID);
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "organization.manage", {
      type: "organization",
      id: ORG_ID,
    });
    expect(mocks.clearLicenseCache).toHaveBeenCalled();
    expect(mocks.cacheSet).toHaveBeenCalledWith("license-key", { value: { status: "active" } }, 2);
  });

  describe("with a development key", () => {
    const request = vi.fn();

    beforeEach(() => {
      vi.stubGlobal("FORMBRICKS_DEVELOPMENT_LICENSES", true);
      vi.stubGlobal("fetch", request);
      mocks.env.ENTERPRISE_LICENSE_KEY = "dev_" + "a".repeat(64);
      mocks.getInstanceId.mockResolvedValue("1".repeat(64));
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      mocks.env.ENTERPRISE_LICENSE_KEY = "";
    });

    test("a member still cannot recheck or contact staging", async () => {
      mocks.can.mockResolvedValue(false);
      expect((await recheck()).status).toBe(403);
      expect(request).not.toHaveBeenCalled();
    });

    test("a manager's recheck invalidates the grant read from a separate server module", async () => {
      request
        .mockResolvedValueOnce(
          Response.json({
            data: {
              status: "active",
              purpose: "development",
              featureAccess: "all",
              expiresAt: new Date(Date.now() + 3600000).toISOString(),
            },
          })
        )
        .mockResolvedValueOnce(new Response(null, { status: 400 }));
      vi.resetModules();
      const { getEnterpriseLicense } = await vi.importActual<
        typeof import("@/modules/ee/license-check/lib/license")
      >("@/modules/ee/license-check/lib/license");
      expect((await getEnterpriseLicense()).active).toBe(true);
      const response = await recheck();
      expect(response.status).toBe(200);
      expect((await response.json()).data).toEqual({ active: false, status: "invalid_license" });
      expect((await getEnterpriseLicense()).active).toBe(false);
      expect(request).toHaveBeenCalledTimes(2);
      expect(mocks.cacheSet).not.toHaveBeenCalled();
      expect(mocks.clearLicenseCache).not.toHaveBeenCalled();
    });
  });

  test("caches a failed fetch as null for the shorter window", async () => {
    mocks.fetchLicenseFresh.mockResolvedValue(null);
    mocks.computeFreshLicenseState.mockResolvedValue({ active: false, status: "unreachable" });
    const response = await recheck();

    expect((await response.json()).data).toEqual({ active: false, status: "unreachable" });
    expect(mocks.cacheSet).toHaveBeenCalledWith("license-key", { value: null }, 1);
  });

  test.each([
    [400, "invalid_license"],
    [403, "instance_mismatch"],
  ])("answers a license server %i as status %s, not as a failure", async (status, expected) => {
    const rejection = new LicenseApiError("refused", status);
    mocks.fetchLicenseFresh.mockRejectedValue(rejection);
    mocks.handleLicenseRejection.mockResolvedValue(expected);
    const response = await recheck();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ active: false, status: expected });
    // ENG-7563: the recheck reads (and records) a rejection through the same handler as the regular check.
    expect(mocks.handleLicenseRejection).toHaveBeenCalledWith(rejection);
  });

  test("fails on an error that is not a license rejection", async () => {
    mocks.fetchLicenseFresh.mockRejectedValue(new Error("socket hang up"));
    mocks.handleLicenseRejection.mockResolvedValue(null);

    expect((await recheck()).status).toBe(500);
  });

  test.each([
    ["a member who can't manage the organization", (action: string) => action === "organization.read"],
    ["someone outside the organization", () => false],
  ])("refuses %s with the same 403, and checks nothing", async (_label, allow) => {
    mocks.can.mockImplementation((_actor: unknown, action: string) => Promise.resolve(allow(action)));
    const response = await recheck();

    expect(response.status).toBe(403);
    expect((await response.json()).detail).toBe("Only owners and managers can recheck the license");
    expect(mocks.fetchLicenseFresh).not.toHaveBeenCalled();
  });

  test("answers a workspace id that names nothing exactly like a workspace in another organization", async () => {
    const withoutRequestId = async (response: Response) => {
      const { requestId: _requestId, ...rest } = await readJson(response);
      return { status: response.status, ...rest };
    };

    mocks.getOrganizationIdFromWorkspaceId.mockRejectedValue(
      new ResourceNotFoundError("workspace", WORKSPACE_ID)
    );
    const unknown = await withoutRequestId(await recheck());

    mocks.getOrganizationIdFromWorkspaceId.mockResolvedValue(ORG_ID);
    mocks.can.mockResolvedValue(false);
    const elsewhere = await withoutRequestId(await recheck());

    expect(unknown.status).toBe(403);
    expect(unknown.detail).toBe("Only owners and managers can recheck the license");
    expect(unknown).toEqual(elsewhere);
    expect(mocks.fetchLicenseFresh).not.toHaveBeenCalled();
  });

  test("answers 400 for an unknown query parameter", async () => {
    const response = await POST(
      new NextRequest(
        `http://localhost/api/internal/license-checks?workspaceId=${WORKSPACE_ID}&organizationId=${ORG_ID}`,
        { method: "POST", headers: SAME_ORIGIN_HEADERS }
      ),
      { params: Promise.resolve({}) }
    );
    expect(response.status).toBe(400);
    expect(mocks.fetchLicenseFresh).not.toHaveBeenCalled();
  });

  test("is refused on Formbricks Cloud", async () => {
    mocks.constants.IS_FORMBRICKS_CLOUD = true;
    expect((await recheck()).status).toBe(403);
    expect(mocks.fetchLicenseFresh).not.toHaveBeenCalled();
  });
});
