import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({
  can: vi.fn(),
  getSession: vi.fn(),
  listUsableBrandKitLooks: vi.fn(),
}));

vi.mock("@/lib/authorization", () => ({ can: mocks.can }));
vi.mock("@/modules/brand-kits/lib/service", () => ({
  listUsableBrandKitLooks: mocks.listUsableBrandKitLooks,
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
const AEG = {
  id: "clkitaeg11111111111111111",
  name: "AEG",
  styling: { allowStyleOverwrite: true, brandColor: { light: "#d7000f" } },
  logo: { url: "https://cdn.example.com/aeg.png" },
  isWorkspaceDefault: true,
};
const PROFESSIONAL = {
  id: "clkitpro11111111111111111",
  name: "Electrolux Professional",
  styling: { allowStyleOverwrite: false, brandColor: { light: "#1d4f91" } },
  logo: null,
  isWorkspaceDefault: false,
};

const list = (id = WORKSPACE_ID) =>
  GET(new NextRequest(`http://localhost/api/internal/workspaces/${id}/brand-kits`), {
    params: Promise.resolve({ workspaceId: id }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({ user: { id: USER_ID } });
  mocks.can.mockResolvedValue(true);
  mocks.listUsableBrandKitLooks.mockResolvedValue([AEG, PROFESSIONAL]);
});

/** ENG-7663: the kit pickers of the survey editor and the Appearance page. */
describe("GET /api/internal/workspaces/{workspaceId}/brand-kits", () => {
  test("lists the kits the caller may use in the workspace, with the look a picker card shows", async () => {
    const response = await list();

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect((await response.json()).data).toEqual([AEG, PROFESSIONAL]);
    expect(mocks.can).toHaveBeenCalledWith({ type: "user", id: USER_ID }, "workspace.read", {
      type: "workspace",
      id: WORKSPACE_ID,
    });
    expect(mocks.listUsableBrandKitLooks).toHaveBeenCalledWith({
      actor: { type: "user", id: USER_ID },
      workspaceId: WORKSPACE_ID,
    });
  });

  test("answers the uniform 403 to a caller who can't read the workspace, listing nothing", async () => {
    mocks.can.mockResolvedValue(false);

    expect((await list()).status).toBe(403);
    expect(mocks.listUsableBrandKitLooks).not.toHaveBeenCalled();
  });

  test("answers the uniform 403 for a workspace deleted since the check", async () => {
    mocks.listUsableBrandKitLooks.mockRejectedValue(new ResourceNotFoundError("Workspace", WORKSPACE_ID));
    expect((await list()).status).toBe(403);
  });

  test("rejects a malformed workspace id before reading anything", async () => {
    expect((await list("not-an-id!")).status).toBe(400);
    expect(mocks.listUsableBrandKitLooks).not.toHaveBeenCalled();
  });

  test("answers 401 without a session", async () => {
    mocks.getSession.mockResolvedValue(null);
    expect((await list()).status).toBe(401);
  });
});
