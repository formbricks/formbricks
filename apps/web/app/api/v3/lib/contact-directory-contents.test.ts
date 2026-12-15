import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { lookupAuthorizedWorkspaceIdsAmong } from "@/lib/authorization/resource-list";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import { requireV3ContactDirectoryContents } from "./contact-directory-contents";

/**
 * The gate's own decisions. Against SpiceDB and Postgres (shared directories, the Contact directories
 * permission, MCP grants) it is proven by `contact-directories/lib/contents.integration.test.ts`.
 */

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/database", () => ({ prisma: { contactDirectory: { findUnique: vi.fn() } } }));
vi.mock("@/lib/authorization/resource-list", () => ({ lookupAuthorizedWorkspaceIdsAmong: vi.fn() }));
vi.mock("@/modules/ee/license-check/lib/utils", () => ({ getIsContactsEnabled: vi.fn() }));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: vi.fn(() => ({ warn: vi.fn(), error: vi.fn() })) },
}));

const contactDirectoryId = "clcd0000000000000000000001";
const apiKey = { apiKeyId: "key_1", organizationId: "clorg000000000000000000001" } as never;
const directory = {
  id: contactDirectoryId,
  organizationId: "clorg000000000000000000001",
  matchingKey: "email",
  workspaces: [{ id: "clws0000000000000000000001" }, { id: "clws0000000000000000000002" }],
};

const gate = (authentication: Parameters<typeof requireV3ContactDirectoryContents>[0] = apiKey) =>
  requireV3ContactDirectoryContents(authentication, contactDirectoryId, "read", "req_1", "/api/v3/x");

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.contactDirectory.findUnique).mockResolvedValue(directory as never);
  vi.mocked(getIsContactsEnabled).mockResolvedValue(true);
  // The real lookup intersects the candidates it is handed with what the actor holds.
  vi.mocked(lookupAuthorizedWorkspaceIdsAmong).mockImplementation(async (_actor, _level, candidates) =>
    (await candidates).filter((id) => id === "clws0000000000000000000002")
  );
});

describe("requireV3ContactDirectoryContents", () => {
  test("answers the directory and the linked workspaces the caller holds", async () => {
    await expect(gate()).resolves.toEqual({
      contactDirectoryId,
      organizationId: directory.organizationId,
      matchingKey: "email",
      workspaceIds: ["clws0000000000000000000002"],
    });
    expect(lookupAuthorizedWorkspaceIdsAmong).toHaveBeenCalledWith(
      { type: "apiKey", id: "key_1" },
      "read",
      expect.any(Promise)
    );
    expect(prisma.contactDirectory.findUnique).toHaveBeenCalledOnce();
  });

  test("401 without an actor, before reading anything", async () => {
    const response = (await gate(null)) as Response;

    expect(response.status).toBe(401);
    expect(prisma.contactDirectory.findUnique).not.toHaveBeenCalled();
  });

  test.each([
    ["an unknown directory", null],
    ["a directory with no linked workspace", { ...directory, workspaces: [] }],
    [
      "a directory whose linked workspaces the caller doesn't hold",
      { ...directory, workspaces: [{ id: "x" }] },
    ],
  ])("403 for %s, without checking the licence", async (_label, found) => {
    vi.mocked(prisma.contactDirectory.findUnique).mockResolvedValue(found as never);

    const response = (await gate()) as Response;

    expect(response.status).toBe(403);
    expect(getIsContactsEnabled).not.toHaveBeenCalled();
  });

  test("403 for a key of another organization, even when the workspace lookup holds one", async () => {
    const response = (await gate({
      apiKeyId: "key_2",
      organizationId: "clorg000000000000000000002",
    } as never)) as Response;

    expect(response.status).toBe(403);
    expect(getIsContactsEnabled).not.toHaveBeenCalled();
  });

  test("the unknown and the refused directory answer the same body", async () => {
    vi.mocked(prisma.contactDirectory.findUnique).mockResolvedValue(null);
    const unknown = await ((await gate()) as Response).json();
    vi.mocked(prisma.contactDirectory.findUnique).mockResolvedValue({
      ...directory,
      workspaces: [],
    } as never);
    const refused = await ((await gate()) as Response).json();

    expect(refused).toEqual(unknown);
  });

  test("403 without the Contacts licence, after authorization", async () => {
    vi.mocked(getIsContactsEnabled).mockResolvedValue(false);

    const response = (await gate()) as Response;

    expect(response.status).toBe(403);
    expect(getIsContactsEnabled).toHaveBeenCalledWith(directory.organizationId);
  });
});
