import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  findWorkspaceByIdOrLegacyEnvId,
  getRememberedClientWorkspaceId,
  resolveClientApiIds,
} from "./resolve-client-id";

vi.mock("server-only", () => ({}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    workspace: {
      findFirst: vi.fn(),
    },
  },
}));

describe("resolveClientApiIds", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("resolves a workspaceId to workspaceId", async () => {
    vi.mocked(prisma.workspace.findFirst).mockResolvedValue({
      id: "ws-456",
    } as Awaited<ReturnType<typeof prisma.workspace.findFirst>>);

    const result = await resolveClientApiIds("ws-456");

    expect(result).toEqual({
      workspaceId: "ws-456",
    });
    expect(prisma.workspace.findFirst).toHaveBeenCalledWith({
      where: { OR: [{ id: "ws-456" }, { legacyEnvironmentId: "ws-456" }] },
      select: { id: true, organizationId: true },
    });
  });

  test("falls back to legacyEnvironmentId when primary lookup fails", async () => {
    vi.mocked(prisma.workspace.findFirst, { partial: true }).mockResolvedValue({ id: "ws-456" });

    const result = await resolveClientApiIds("env-old-123");

    expect(result).toEqual({ workspaceId: "ws-456" });
    expect(prisma.workspace.findFirst).toHaveBeenCalledTimes(1);
    expect(prisma.workspace.findFirst).toHaveBeenCalledWith({
      where: { OR: [{ id: "env-old-123" }, { legacyEnvironmentId: "env-old-123" }] },
      select: { id: true, organizationId: true },
    });
  });

  test("returns null when both lookups fail", async () => {
    vi.mocked(prisma.workspace.findFirst).mockResolvedValue(null);

    const result = await resolveClientApiIds("unknown-id");

    expect(result).toBeNull();
    expect(prisma.workspace.findFirst).toHaveBeenCalledTimes(1);
  });
});

// ENG-3703: the hint the client routes use to read a cached payload without the lookup.
describe("getRememberedClientWorkspaceId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("remembers the workspace an id resolved to, and forgets it once the id no longer resolves", async () => {
    expect(getRememberedClientWorkspaceId("env-remembered")).toBeUndefined();

    vi.mocked(prisma.workspace.findFirst, { partial: true }).mockResolvedValue({ id: "ws-remembered" });
    await resolveClientApiIds("env-remembered");
    expect(getRememberedClientWorkspaceId("env-remembered")).toBe("ws-remembered");

    vi.mocked(prisma.workspace.findFirst).mockResolvedValue(null);
    await resolveClientApiIds("env-remembered");
    expect(getRememberedClientWorkspaceId("env-remembered")).toBeUndefined();
  });

  test("holds at most 10,000 ids, dropping the oldest first", async () => {
    vi.mocked(prisma.workspace.findFirst, { partial: true }).mockResolvedValue({ id: "ws-bound" });
    for (let i = 0; i <= 10_000; i++) {
      await resolveClientApiIds(`bound-${i}`);
    }

    expect(getRememberedClientWorkspaceId("bound-0")).toBeUndefined();
    expect(getRememberedClientWorkspaceId("bound-1")).toBe("ws-bound");
    expect(getRememberedClientWorkspaceId("bound-10000")).toBe("ws-bound");
  });
});

describe("findWorkspaceByIdOrLegacyEnvId", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("returns workspace when found by primary id", async () => {
    vi.mocked(prisma.workspace.findFirst, { partial: true }).mockResolvedValue({ id: "ws-123" });

    const result = await findWorkspaceByIdOrLegacyEnvId("ws-123");

    expect(result).toEqual({ id: "ws-123" });
    expect(prisma.workspace.findFirst).toHaveBeenCalledTimes(1);
  });

  test("returns workspace when found by legacyEnvironmentId", async () => {
    vi.mocked(prisma.workspace.findFirst, { partial: true }).mockResolvedValue({ id: "ws-123" });

    const result = await findWorkspaceByIdOrLegacyEnvId("env-old");

    expect(result).toEqual({ id: "ws-123" });
    expect(prisma.workspace.findFirst).toHaveBeenCalledTimes(1);
  });

  test("returns null when not found by either lookup", async () => {
    vi.mocked(prisma.workspace.findFirst).mockResolvedValue(null);

    const result = await findWorkspaceByIdOrLegacyEnvId("nonexistent");

    expect(result).toBeNull();
  });
});
