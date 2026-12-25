import { describe, expect, test, vi } from "vitest";
import { ContactDirectoryContentsNotWritableError } from "./directory-errors";
import { type TDirectoryContentsWriteAccess, assertMayLinkInto } from "./directory-link-access";

const access = (overrides: Partial<TDirectoryContentsWriteAccess> = {}): TDirectoryContentsWriteAccess => ({
  writableWorkspaceIds: [],
  wholeOrganization: "denied",
  ...overrides,
});

/** The directory as the save finds it under its lock; the lookups count how often they are asked. */
const directory = ({
  linkedWorkspaceIds = [] as string[],
  holdsContents = false,
  organizationWorkspaceIds = [] as string[],
} = {}) => ({
  linkedWorkspaceIds,
  holdsContents: vi.fn(() => Promise.resolve(holdsContents)),
  organizationWorkspaceIds: vi.fn(() => Promise.resolve(organizationWorkspaceIds)),
});

describe("assertMayLinkInto", () => {
  describe("a directory with workspaces", () => {
    test("takes the link from a caller who writes one of them, without reading its contents", async () => {
      const found = directory({ linkedWorkspaceIds: ["x", "y"], holdsContents: true });

      await expect(
        assertMayLinkInto({ ...found, access: access({ writableWorkspaceIds: ["y"] }) })
      ).resolves.toBe(undefined);
      expect(found.holdsContents).not.toHaveBeenCalled();
    });

    test("refuses a caller who writes none of them, even one whose access covers the organization", async () => {
      const found = directory({ linkedWorkspaceIds: ["x"] });

      await expect(
        assertMayLinkInto({
          ...found,
          access: access({ writableWorkspaceIds: ["w"], wholeOrganization: "granted" }),
        })
      ).rejects.toBeInstanceOf(ContactDirectoryContentsNotWritableError);
    });
  });

  describe("a directory with no workspaces", () => {
    test("that is truly empty takes the link from anyone, without asking for the organization's workspaces", async () => {
      const found = directory();

      await expect(assertMayLinkInto({ ...found, access: access() })).resolves.toBe(undefined);
      expect(found.organizationWorkspaceIds).not.toHaveBeenCalled();
    });

    test("that holds contents refuses a caller whose access doesn't cover the organization", async () => {
      const found = directory({ holdsContents: true, organizationWorkspaceIds: ["w"] });

      await expect(
        assertMayLinkInto({ ...found, access: access({ writableWorkspaceIds: ["w"] }) })
      ).rejects.toBeInstanceOf(ContactDirectoryContentsNotWritableError);
      expect(found.organizationWorkspaceIds).not.toHaveBeenCalled();
    });

    test("that holds contents takes the link from organization manage", async () => {
      const found = directory({ holdsContents: true });

      await expect(
        assertMayLinkInto({ ...found, access: access({ wholeOrganization: "granted" }) })
      ).resolves.toBe(undefined);
      expect(found.organizationWorkspaceIds).not.toHaveBeenCalled();
    });

    test("that holds contents takes the link from a key that writes every workspace of the organization", async () => {
      const found = directory({ holdsContents: true, organizationWorkspaceIds: ["v", "w"] });

      await expect(
        assertMayLinkInto({
          ...found,
          access: access({
            writableWorkspaceIds: ["w", "v"],
            wholeOrganization: "whenEveryWorkspaceWritable",
          }),
        })
      ).resolves.toBe(undefined);
    });

    test("that holds contents refuses a key missing write on one workspace of the organization", async () => {
      const found = directory({ holdsContents: true, organizationWorkspaceIds: ["v", "w"] });

      await expect(
        assertMayLinkInto({
          ...found,
          access: access({ writableWorkspaceIds: ["w"], wholeOrganization: "whenEveryWorkspaceWritable" }),
        })
      ).rejects.toBeInstanceOf(ContactDirectoryContentsNotWritableError);
    });
  });
});
