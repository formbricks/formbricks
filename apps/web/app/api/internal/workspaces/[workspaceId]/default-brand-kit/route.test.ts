import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { AuthorizationError, ResourceNotFoundError } from "@formbricks/types/errors";
import { SAME_ORIGIN_REQUEST_HEADERS } from "@/app/api/v3/lib/test-utils";
import { rateLimitConfigs } from "@/modules/core/rate-limit/rate-limit-configs";
import type { TRateLimitConfig } from "@/modules/core/rate-limit/types/rate-limit";
import { PUT } from "./route";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  applyRateLimit: vi.fn<(config: TRateLimitConfig, identifier: string) => Promise<void>>(),
  queueAuditEvent: vi.fn(),
  assertCanSetWorkspaceDefaultBrandKit: vi.fn(),
  setWorkspaceDefaultBrandKit: vi.fn(),
}));

vi.mock("@/modules/brand-kits/lib/authorization", () => ({
  assertCanSetWorkspaceDefaultBrandKit: mocks.assertCanSetWorkspaceDefaultBrandKit,
}));
vi.mock("@/modules/brand-kits/lib/service", () => ({
  setWorkspaceDefaultBrandKit: mocks.setWorkspaceDefaultBrandKit,
}));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: mocks.applyRateLimit }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEvent: mocks.queueAuditEvent }));
vi.mock("@/app/lib/api/with-api-logging", () => ({
  buildAuditLogBaseObject: vi.fn((action: string, targetType: string) => ({
    action,
    targetType,
    status: "failure",
  })),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

const USER_ID = "cluser1111111111111111111";
const ORG_ID = "clorg11111111111111111111";
const WORKSPACE_ID = "clwork1111111111111111111";
const OLD_KIT_ID = "clkitold11111111111111111";
const NEW_KIT_ID = "clkitnew11111111111111111";

const put = (body: unknown, id = WORKSPACE_ID) =>
  PUT(
    new NextRequest(`http://localhost/api/internal/workspaces/${id}/default-brand-kit`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...SAME_ORIGIN_REQUEST_HEADERS },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ workspaceId: id }) }
  );

/** The rate limits charged, by namespace and identifier, after the wrapper's own per-user one. */
const operationLimits = () =>
  mocks.applyRateLimit.mock.calls
    .filter(([config]) => config.namespace !== rateLimitConfigs.api.internal.namespace)
    .map(([config, identifier]) => [config.namespace, identifier]);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.applyRateLimit.mockResolvedValue(undefined);
  mocks.assertCanSetWorkspaceDefaultBrandKit.mockResolvedValue(undefined);
  mocks.setWorkspaceDefaultBrandKit.mockResolvedValue({
    organizationId: ORG_ID,
    previousBrandKitId: OLD_KIT_ID,
  });
});

/** ENG-7663: the Appearance page's Brand kit card picks the Workspace default kit. */
describe("PUT /api/internal/workspaces/{workspaceId}/default-brand-kit", () => {
  test("lets a member with Manage access make a usable kit the workspace default, and audits it", async () => {
    const response = await put({ brandKitId: NEW_KIT_ID });

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({
      workspaceId: WORKSPACE_ID,
      defaultBrandKitId: NEW_KIT_ID,
    });
    expect(mocks.assertCanSetWorkspaceDefaultBrandKit).toHaveBeenCalledWith({
      actor: { type: "user", id: USER_ID },
      brandKitId: NEW_KIT_ID,
      workspaceId: WORKSPACE_ID,
    });
    expect(mocks.setWorkspaceDefaultBrandKit).toHaveBeenCalledWith(WORKSPACE_ID, NEW_KIT_ID);
    expect(operationLimits()).toEqual([[rateLimitConfigs.actions.stateMutation.namespace, WORKSPACE_ID]]);
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "updated",
        targetType: "workspace",
        status: "success",
        targetId: WORKSPACE_ID,
        organizationId: ORG_ID,
        oldObject: { defaultBrandKitId: OLD_KIT_ID },
        newObject: { defaultBrandKitId: NEW_KIT_ID },
      })
    );
  });

  test("answers 403 and writes nothing when the caller may not set this kit as the default", async () => {
    mocks.assertCanSetWorkspaceDefaultBrandKit.mockRejectedValue(
      new AuthorizationError("Brand kit is not available in this workspace")
    );

    expect((await put({ brandKitId: NEW_KIT_ID })).status).toBe(403);
    expect(mocks.setWorkspaceDefaultBrandKit).not.toHaveBeenCalled();
  });

  test("answers the same 403 for a kit of another organization, or one that doesn't exist", async () => {
    mocks.assertCanSetWorkspaceDefaultBrandKit.mockRejectedValue(
      new ResourceNotFoundError("BrandKit", NEW_KIT_ID)
    );

    expect((await put({ brandKitId: NEW_KIT_ID })).status).toBe(403);
    expect(mocks.setWorkspaceDefaultBrandKit).not.toHaveBeenCalled();
  });

  test("rejects a body without a kit id", async () => {
    expect((await put({})).status).toBe(400);
    expect((await put({ brandKitId: NEW_KIT_ID, name: "x" })).status).toBe(400);
    expect(mocks.assertCanSetWorkspaceDefaultBrandKit).not.toHaveBeenCalled();
  });

  test("answers 401 without a session", async () => {
    mocks.getSession.mockResolvedValue(null);
    expect((await put({ brandKitId: NEW_KIT_ID })).status).toBe(401);
  });
});
