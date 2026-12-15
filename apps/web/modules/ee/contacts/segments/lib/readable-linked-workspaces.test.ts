import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { lookupAuthorizedWorkspaceIdsAmong } from "@/lib/authorization/resource-list";
import { getUserReadableLinkedWorkspaceIds } from "./readable-linked-workspaces";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/database", () => ({ prisma: { workspace: { findMany: vi.fn() } } }));
vi.mock("@/lib/authorization/resource-list", () => ({ lookupAuthorizedWorkspaceIdsAmong: vi.fn() }));

describe("getUserReadableLinkedWorkspaceIds", () => {
  beforeEach(() => {
    vi.mocked(prisma.workspace.findMany).mockResolvedValue([
      { id: "ws_b" },
      { id: "ws_a" },
      { id: "ws_c" },
    ] as never);
    vi.mocked(lookupAuthorizedWorkspaceIdsAmong).mockImplementation(async (_actor, _action, candidates) =>
      (await candidates).filter((id) => id !== "ws_c")
    );
  });

  test("returns the directory's linked workspaces the user can read, sorted", async () => {
    await expect(getUserReadableLinkedWorkspaceIds("user_1", "dir_1")).resolves.toEqual(["ws_a", "ws_b"]);
    expect(prisma.workspace.findMany).toHaveBeenCalledWith({
      where: { contactDirectoryId: "dir_1" },
      select: { id: true },
    });
    expect(lookupAuthorizedWorkspaceIdsAmong).toHaveBeenCalledWith(
      { type: "user", id: "user_1" },
      "read",
      expect.any(Promise)
    );
  });
});
