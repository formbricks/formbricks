import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { AuthorizationError } from "@formbricks/types/errors";
import { getV3AuthorizationActor } from "@/app/api/v3/lib/auth";
import { can } from "@/lib/authorization";
import { lookupAuthorizedWorkspaceIdsAmong } from "@/lib/authorization/resource-list";
import {
  authentication,
  organizationId,
  userId,
  workspaceId,
} from "./__fixtures__/contact-directory-operations";
import { resolveV3DirectoryContentsWriteAccess } from "./contents-write-access";

vi.mock("server-only", () => ({}));
vi.mock("@formbricks/database", () => ({ prisma: { workspace: { findMany: vi.fn() } } }));
vi.mock("@/app/api/v3/lib/auth", () => ({ getV3AuthorizationActor: vi.fn() }));
vi.mock("@/lib/authorization", () => ({ can: vi.fn() }));
vi.mock("@/lib/authorization/resource-list", () => ({ lookupAuthorizedWorkspaceIdsAmong: vi.fn() }));

const user = { type: "user" as const, id: userId };
const apiKey = { type: "apiKey" as const, id: "clak1234567890123456789012" };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(prisma.workspace.findMany, { partial: true, deep: true }).mockResolvedValue([
    { id: workspaceId },
  ]);
  vi.mocked(lookupAuthorizedWorkspaceIdsAmong).mockResolvedValue([workspaceId]);
});

describe("resolveV3DirectoryContentsWriteAccess", () => {
  test("looks up the caller's write among the organization's workspaces", async () => {
    vi.mocked(getV3AuthorizationActor).mockReturnValue(apiKey);

    const access = await resolveV3DirectoryContentsWriteAccess(authentication, organizationId);

    expect(access.writableWorkspaceIds).toEqual([workspaceId]);
    expect(prisma.workspace.findMany).toHaveBeenCalledWith({
      where: { organizationId },
      select: { id: true },
    });
    expect(lookupAuthorizedWorkspaceIdsAmong).toHaveBeenCalledWith(apiKey, "write", expect.any(Promise));
    await expect(vi.mocked(lookupAuthorizedWorkspaceIdsAmong).mock.calls[0][2]).resolves.toEqual([
      workspaceId,
    ]);
  });

  test("an API key covers the organization only by writing every workspace, decided by the save", async () => {
    vi.mocked(getV3AuthorizationActor).mockReturnValue(apiKey);

    const access = await resolveV3DirectoryContentsWriteAccess(authentication, organizationId);

    expect(access.wholeOrganization).toBe("whenEveryWorkspaceWritable");
    expect(can).not.toHaveBeenCalled();
  });

  test.each([
    [true, "granted"],
    [false, "denied"],
  ] as const)("a user with organization manage %s covers the organization: %s", async (allowed, expected) => {
    vi.mocked(getV3AuthorizationActor).mockReturnValue(user);
    vi.mocked(can).mockResolvedValue(allowed);

    const access = await resolveV3DirectoryContentsWriteAccess(authentication, organizationId);

    expect(access.wholeOrganization).toBe(expected);
    expect(can).toHaveBeenCalledWith(user, "organization.manage", {
      type: "organization",
      id: organizationId,
    });
  });

  test("a refused organization check is a denial, not an error", async () => {
    vi.mocked(getV3AuthorizationActor).mockReturnValue(user);
    vi.mocked(can).mockRejectedValue(new AuthorizationError("no"));

    const access = await resolveV3DirectoryContentsWriteAccess(authentication, organizationId);

    expect(access.wholeOrganization).toBe("denied");
  });

  test("without an actor nothing is writable and nothing is looked up", async () => {
    vi.mocked(getV3AuthorizationActor).mockReturnValue(null);

    expect(await resolveV3DirectoryContentsWriteAccess(authentication, organizationId)).toEqual({
      writableWorkspaceIds: [],
      wholeOrganization: "denied",
    });
    expect(lookupAuthorizedWorkspaceIdsAmong).not.toHaveBeenCalled();
    expect(prisma.workspace.findMany).not.toHaveBeenCalled();
  });
});
