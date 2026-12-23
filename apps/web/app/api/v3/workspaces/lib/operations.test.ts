import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { lookupAuthorizedWorkspaceIds } from "@/lib/authorization/resource-list";
import { getOrganizationScopedWorkspacesByIdsForUser, getWorkspacesByIds } from "@/lib/workspace/service";
import { listV3Workspaces } from "./operations";

// `vitestSetup.ts` fakes `createHash`, which would make every caller's cursor fingerprint alike.
vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("crypto", async (importOriginal) => await importOriginal<typeof import("crypto")>());

const loggerMocks = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn() }));

vi.mock("@/lib/workspace/service", () => ({
  getWorkspacesByIds: vi.fn(),
  getOrganizationScopedWorkspacesByIdsForUser: vi.fn(),
}));
vi.mock("@/lib/authorization/resource-list", () => ({ lookupAuthorizedWorkspaceIds: vi.fn() }));
vi.mock("@/modules/ee/analysis/lib/dashboard-viewer-access", () => ({
  listDashboardViewerWorkspacesForUser: vi.fn(() => Promise.resolve([])),
}));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => loggerMocks) },
}));

const sessionAuth = {
  user: { id: "user_1" },
  expires: "2026-07-01T00:00:00.000Z",
} as unknown as TV3Authentication;

const params = (authentication: TV3Authentication, query: { limit?: number; cursor?: string } = {}) => ({
  authentication,
  query: { limit: 50, ...query },
  requestId: "req_1",
  instance: "/api/mcp",
});

// A workspace as the services return it, plus a field the DTO must not carry: the operation serializes
// it down to the DTO whatever the service hands it.
const ws = (id: string, name: string, organizationId: string, contactDirectoryId: string | null = null) =>
  ({
    id,
    name,
    organizationId,
    contactDirectoryId,
    config: { secret: "should-not-leak" },
  }) as unknown as Awaited<ReturnType<typeof getWorkspacesByIds>>[number];

describe("listV3Workspaces", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(lookupAuthorizedWorkspaceIds).mockResolvedValue([]);
  });

  test("session user: aggregates + dedupes across orgs and returns the minimal DTO only", async () => {
    vi.mocked(lookupAuthorizedWorkspaceIds).mockResolvedValue(["w1", "w2", "w3"]);
    vi.mocked(getOrganizationScopedWorkspacesByIdsForUser).mockResolvedValue([
      ws("w1", "Alpha", "org_1", "dir_1"),
      ws("w2", "Beta", "org_1", "dir_1"),
      ws("w2", "Beta", "org_1", "dir_1"),
      ws("w3", "Gamma", "org_2"),
    ]);

    const res = await listV3Workspaces(params(sessionAuth));
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.data).toEqual([
      { id: "w1", name: "Alpha", organizationId: "org_1", contactDirectoryId: "dir_1" },
      { id: "w2", name: "Beta", organizationId: "org_1", contactDirectoryId: "dir_1" },
      { id: "w3", name: "Gamma", organizationId: "org_2", contactDirectoryId: null },
    ]);
    expect(body.meta).toEqual({ limit: 50, nextCursor: null });
    // Only the DTO fields — no config/styling/entity internals leak.
    expect(Object.keys(body.data[0])).toEqual(["id", "name", "organizationId", "contactDirectoryId"]);
    expect(lookupAuthorizedWorkspaceIds).toHaveBeenCalledExactlyOnceWith({ id: "user_1", type: "user" });
    expect(getOrganizationScopedWorkspacesByIdsForUser).toHaveBeenCalledExactlyOnceWith("user_1", [
      "w1",
      "w2",
      "w3",
    ]);
  });

  test("returns workspaces in a deterministic order (name, then id)", async () => {
    vi.mocked(lookupAuthorizedWorkspaceIds).mockResolvedValue(["w3", "w1", "w2"]);
    vi.mocked(getOrganizationScopedWorkspacesByIdsForUser).mockResolvedValue([
      ws("w3", "Zeta", "org_1"),
      ws("w1", "alpha", "org_1"),
      ws("w2", "Beta", "org_1"),
    ]);

    const res = await listV3Workspaces(params(sessionAuth));
    const body = await res.json();

    expect((body.data as { name: string }[]).map((w) => w.name)).toEqual(["alpha", "Beta", "Zeta"]);
  });

  test("pages with a cursor, in name order, without skipping or repeating a workspace", async () => {
    vi.mocked(lookupAuthorizedWorkspaceIds).mockResolvedValue(["w1", "w2", "w3"]);
    vi.mocked(getOrganizationScopedWorkspacesByIdsForUser).mockResolvedValue([
      ws("w3", "Gamma", "org_1"),
      ws("w1", "alpha", "org_1"),
      ws("w2", "Beta", "org_1"),
    ]);

    const first = await (await listV3Workspaces(params(sessionAuth, { limit: 2 }))).json();
    expect((first.data as { id: string }[]).map((w) => w.id)).toEqual(["w1", "w2"]);
    expect(first.meta).toEqual({ limit: 2, nextCursor: expect.any(String) });

    const second = await (
      await listV3Workspaces(params(sessionAuth, { limit: 2, cursor: first.meta.nextCursor }))
    ).json();
    expect((second.data as { id: string }[]).map((w) => w.id)).toEqual(["w3"]);
    expect(second.meta.nextCursor).toBeNull();
  });

  test("a forged cursor, or one another caller was given, is a 400 naming cursor", async () => {
    vi.mocked(lookupAuthorizedWorkspaceIds).mockResolvedValue(["w1", "w2"]);
    vi.mocked(getOrganizationScopedWorkspacesByIdsForUser).mockResolvedValue([
      ws("w1", "Alpha", "org_1"),
      ws("w2", "Beta", "org_1"),
    ]);
    const first = await (await listV3Workspaces(params(sessionAuth, { limit: 1 }))).json();

    const otherUser = { user: { id: "user_2" } } as unknown as TV3Authentication;
    for (const response of [
      await listV3Workspaces(params(otherUser, { limit: 1, cursor: first.meta.nextCursor })),
      await listV3Workspaces(params(sessionAuth, { cursor: "not-a-cursor" })),
    ]) {
      expect(response.status).toBe(400);
      expect((await response.json()).invalid_params).toEqual([
        { name: "cursor", reason: expect.any(String) },
      ]);
    }
  });

  test("session user with no authorized workspaces → empty list", async () => {
    vi.mocked(lookupAuthorizedWorkspaceIds).mockResolvedValue([]);
    vi.mocked(getOrganizationScopedWorkspacesByIdsForUser).mockResolvedValue([]);

    const res = await listV3Workspaces(params(sessionAuth));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data).toEqual([]);
    expect(lookupAuthorizedWorkspaceIds).toHaveBeenCalledExactlyOnceWith({ id: "user_1", type: "user" });
    expect(getOrganizationScopedWorkspacesByIdsForUser).toHaveBeenCalledExactlyOnceWith("user_1", []);
  });

  test("api key: returns only same-organization workspaces in workspacePermissions", async () => {
    const keyAuth = {
      apiKeyId: "key_1",
      organizationId: "org_1",
      workspacePermissions: [
        { workspaceId: "w1", permission: "read" },
        { workspaceId: "w9", permission: "write" },
      ],
    } as unknown as TV3Authentication;
    vi.mocked(lookupAuthorizedWorkspaceIds).mockResolvedValue(["w1", "w9"]);
    vi.mocked(getWorkspacesByIds).mockResolvedValue([ws("w1", "Alpha", "org_1", "dir_1")]);

    const res = await listV3Workspaces(params(keyAuth));
    const body = await res.json();

    expect(body.data).toEqual([
      { id: "w1", name: "Alpha", organizationId: "org_1", contactDirectoryId: "dir_1" },
    ]);
    expect(getWorkspacesByIds).toHaveBeenCalledExactlyOnceWith("org_1", ["w1", "w9"]);
    // API-key path must never use the user membership resolver.
    expect(getOrganizationScopedWorkspacesByIdsForUser).not.toHaveBeenCalled();
    expect(lookupAuthorizedWorkspaceIds).toHaveBeenCalledExactlyOnceWith({
      id: "key_1",
      type: "apiKey",
    });
  });

  test("no authentication → 401", async () => {
    const res = await listV3Workspaces(params(null));
    expect(res.status).toBe(401);
    expect(lookupAuthorizedWorkspaceIds).not.toHaveBeenCalled();
  });

  test("an unexpected service failure is logged and returned as a 500 (never thrown)", async () => {
    vi.mocked(lookupAuthorizedWorkspaceIds).mockRejectedValue(new Error("AuthZed exploded"));
    const res = await listV3Workspaces(params(sessionAuth));
    expect(res.status).toBe(500);
  });
});
