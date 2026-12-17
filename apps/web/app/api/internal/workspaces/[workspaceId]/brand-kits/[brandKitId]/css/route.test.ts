import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { AuthorizationError, ResourceNotFoundError } from "@formbricks/types/errors";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  getSession: vi.fn(),
  assertCanUseBrandKit: vi.fn(),
  getBrandKitDeliveredCss: vi.fn(),
}));

vi.mock("@/lib/authorization", () => ({ can: mocks.can }));
vi.mock("@/modules/brand-kits/lib/authorization", () => ({
  assertCanUseBrandKit: mocks.assertCanUseBrandKit,
}));
vi.mock("@/modules/brand-kits/lib/service", () => ({
  getBrandKitDeliveredCss: mocks.getBrandKitDeliveredCss,
}));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: mocks.getSession }));
vi.mock("@/app/api/v1/auth", () => ({ authenticateRequest: vi.fn() }));
vi.mock("@/modules/core/rate-limit/helpers", () => ({
  applyRateLimit: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() })), error: vi.fn() },
}));
vi.mock("server-only", () => ({}));

const USER_ID = "cluser1111111111111111111";
const WORKSPACE_ID = "clwork1111111111111111111";
const KIT_ID = "clkitaeg11111111111111111";
const COMPILED = { light: "@layer fb-workspace{.a{}}", dark: null };

const get = () =>
  GET(new NextRequest(`http://localhost/api/internal/workspaces/${WORKSPACE_ID}/brand-kits/${KIT_ID}/css`), {
    params: Promise.resolve({ workspaceId: WORKSPACE_ID, brandKitId: KIT_ID }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.can.mockResolvedValue(true);
  mocks.assertCanUseBrandKit.mockResolvedValue(undefined);
  mocks.getBrandKitDeliveredCss.mockResolvedValue(COMPILED);
});

// Review fix 10: a kit picked in the survey editor previews with its CSS before the save.
describe("GET /api/internal/workspaces/{workspaceId}/brand-kits/{brandKitId}/css", () => {
  test("answers the compiled CSS respondents get, for a kit the caller can use in the workspace", async () => {
    const response = await get();

    expect(response.status).toBe(200);
    expect((await response.json()).data).toEqual({ compiled: COMPILED });
    expect(mocks.assertCanUseBrandKit).toHaveBeenCalledWith({
      actor: { type: "user", id: USER_ID },
      brandKitId: KIT_ID,
      workspaceId: WORKSPACE_ID,
    });
  });

  test.each([
    ["not available in the workspace", new AuthorizationError("not available"), 403],
    ["unknown or of another organization", new ResourceNotFoundError("BrandKit", KIT_ID), 403],
  ])("a kit %s answers %i and reads nothing", async (_case, error, status) => {
    mocks.assertCanUseBrandKit.mockRejectedValue(error);

    expect((await get()).status).toBe(status);
    expect(mocks.getBrandKitDeliveredCss).not.toHaveBeenCalled();
  });

  test("a check that fails for another reason (SpiceDB unreachable) is a 500, not a refusal", async () => {
    mocks.assertCanUseBrandKit.mockRejectedValue(new Error("SpiceDB unreachable"));

    expect((await get()).status).toBe(500);
    expect(mocks.getBrandKitDeliveredCss).not.toHaveBeenCalled();
  });

  test("a kit without CSS answers null", async () => {
    mocks.getBrandKitDeliveredCss.mockResolvedValue(undefined);

    expect((await (await get()).json()).data).toEqual({ compiled: null });
  });
});
