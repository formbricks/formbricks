import {
  ORG,
  OTHER_ORG,
  UPDATED_AT,
  db,
  dir,
  directories,
  directoryOf,
  log,
  setup,
  survey,
  surveys,
  ws,
} from "./__mocks__/directory-service-setup";
import { describe, expect, test, vi } from "vitest";
import {
  ContactDirectoryArchiveHasWorkspacesError,
  ContactDirectoryArchivedError,
  ContactDirectoryNameRequiredError,
  ContactDirectoryNotFoundError,
  ContactDirectoryWorkspacesInOtherDirectoryError,
} from "./directory-errors";
import { getSharedContactDirectoryName, updateContactDirectory } from "./directory-service";

describe("updateContactDirectory", () => {
  test("renames the directory and returns the before and after", async () => {
    setup({ ws: [ws("w1", "d1")], dirs: [dir("d1")] });

    const result = await updateContactDirectory({ organizationId: ORG, directoryId: "d1", name: " Nw " });

    expect(result).toEqual({
      previous: { name: "Directory d1", workspaceIds: ["w1"], isArchived: false },
      next: { name: "Nw", workspaceIds: ["w1"], isArchived: false, pausedSurveyIds: [] },
    });
  });

  test("moves updatedAt past the stored millisecond even when the clock has not", async () => {
    setup({ ws: [ws("w1", "d1")], dirs: [dir("d1")] });
    // The app clock reads the same millisecond the locked row already carries.
    vi.useFakeTimers();
    vi.setSystemTime(UPDATED_AT);

    try {
      await updateContactDirectory({ organizationId: ORG, directoryId: "d1", name: "Nw" });
    } finally {
      vi.useRealTimers();
    }

    // A second PATCH with the old expectedUpdatedAt must still see a new version and answer 409.
    expect(db.contactDirectory.update).toHaveBeenCalledWith({
      where: { id: "d1" },
      data: {
        name: "Nw",
        isArchived: false,
        updatedAt: new Date(UPDATED_AT.getTime() + 1),
      },
    });
  });

  test.each(["", "   "])("refuses a blank name (%j)", async (name) => {
    setup({ ws: [ws("w1", "d1")], dirs: [dir("d1", { name: "Old" })] });

    await expect(
      updateContactDirectory({ organizationId: ORG, directoryId: "d1", name })
    ).rejects.toBeInstanceOf(ContactDirectoryNameRequiredError);
    expect(db.contactDirectory.update).not.toHaveBeenCalled();
  });

  test("adds a workspace with no directory", async () => {
    setup({ ws: [ws("w1", "d1"), ws("w2", null)], dirs: [dir("d1")] });

    await updateContactDirectory({ organizationId: ORG, directoryId: "d1", workspaceIds: ["w1", "w2"] });

    expect(directoryOf("w2")).toBe("d1");
  });

  test("refuses to take a workspace from another directory", async () => {
    setup({ ws: [ws("w1", "d1"), ws("w2", "d2")], dirs: [dir("d1"), dir("d2")] });

    await expect(
      updateContactDirectory({ organizationId: ORG, directoryId: "d1", workspaceIds: ["w1", "w2"] })
    ).rejects.toBeInstanceOf(ContactDirectoryWorkspacesInOtherDirectoryError);
    expect(directoryOf("w2")).toBe("d2");
  });

  // Decision 1: removal only unlinks the workspace; nothing else is written.
  test("removes a workspace by clearing its directory only", async () => {
    setup({ ws: [ws("w1", "d1"), ws("w2", "d1")], dirs: [dir("d1")], srv: [survey("s1", "w2")] });

    const result = await updateContactDirectory({
      organizationId: ORG,
      directoryId: "d1",
      workspaceIds: ["w1"],
    });

    expect(directoryOf("w2")).toBeNull();
    expect(db.survey.updateManyAndReturn).not.toHaveBeenCalled();
    expect(db.segment.updateMany).not.toHaveBeenCalled();
    expect(db.contact.updateMany).not.toHaveBeenCalled();
    expect(result.next).toEqual({
      name: "Directory d1",
      workspaceIds: ["w1"],
      isArchived: false,
      pausedSurveyIds: [],
    });
  });

  test("pauses the targeted surveys only of removed workspaces it was asked to", async () => {
    setup({
      ws: [ws("w1", "d1"), ws("w2", "d1"), ws("w3", "d1")],
      dirs: [dir("d1")],
      srv: [survey("s1", "w1"), survey("s2", "w2"), survey("s3", "w3"), survey("s4", "w2", false)],
    });

    const result = await updateContactDirectory({
      organizationId: ORG,
      directoryId: "d1",
      workspaceIds: ["w1"],
      // w1 stays, so its survey keeps running; w3 is removed without pausing.
      pauseSurveysInWorkspaceIds: ["w1", "w2"],
    });

    expect(surveys.map(({ id, status }) => [id, status])).toEqual([
      ["s1", "inProgress"],
      ["s2", "paused"],
      ["s3", "inProgress"],
      ["s4", "inProgress"],
    ]);
    expect(result.next.pausedSurveyIds).toEqual(["s2"]);
    expect(log.indexOf("pause s2")).toBeLessThan(log.indexOf("set w2,w3 to null"));
  });

  test("leaves the directory active with no workspaces when its last workspace is removed", async () => {
    setup({ ws: [ws("w1", "d1")], dirs: [dir("d1")] });

    const result = await updateContactDirectory({ organizationId: ORG, directoryId: "d1", workspaceIds: [] });

    expect(directories[0].isArchived).toBe(false);
    expect(directoryOf("w1")).toBeNull();
    expect(result.next).toMatchObject({ workspaceIds: [], isArchived: false });
  });

  test("removes the last workspace and archives the directory in one save when asked", async () => {
    setup({ ws: [ws("w1", "d1")], dirs: [dir("d1")] });

    const result = await updateContactDirectory({
      organizationId: ORG,
      directoryId: "d1",
      workspaceIds: [],
      isArchived: true,
    });

    expect(directories[0].isArchived).toBe(true);
    expect(directoryOf("w1")).toBeNull();
    expect(result.next).toMatchObject({ workspaceIds: [], isArchived: true });
  });

  test("refuses to archive a directory that still has workspaces", async () => {
    setup({ ws: [ws("w1", "d1")], dirs: [dir("d1")] });

    await expect(
      updateContactDirectory({ organizationId: ORG, directoryId: "d1", isArchived: true })
    ).rejects.toBeInstanceOf(ContactDirectoryArchiveHasWorkspacesError);
    expect(directories[0].isArchived).toBe(false);
  });

  test("archives a directory with no workspaces", async () => {
    setup({ ws: [], dirs: [dir("d1")] });

    await updateContactDirectory({ organizationId: ORG, directoryId: "d1", isArchived: true });

    expect(directories[0].isArchived).toBe(true);
  });

  test("unarchives a directory without giving it a workspace", async () => {
    setup({ ws: [], dirs: [dir("d1", { isArchived: true })] });

    const result = await updateContactDirectory({
      organizationId: ORG,
      directoryId: "d1",
      isArchived: false,
    });

    expect(directories[0].isArchived).toBe(false);
    expect(result.next).toMatchObject({ workspaceIds: [], isArchived: false });
  });

  test("keeps a directory active when a save removes every workspace and asks it to stay active", async () => {
    setup({ ws: [ws("w1", "d1")], dirs: [dir("d1")] });

    await updateContactDirectory({
      organizationId: ORG,
      directoryId: "d1",
      isArchived: false,
      workspaceIds: [],
    });

    expect(directories[0].isArchived).toBe(false);
    expect(directoryOf("w1")).toBeNull();
  });

  test("gives an archived directory workspaces only when the same save unarchives it", async () => {
    setup({ ws: [ws("w1", null)], dirs: [dir("d1", { isArchived: true })] });

    await expect(
      updateContactDirectory({ organizationId: ORG, directoryId: "d1", workspaceIds: ["w1"] })
    ).rejects.toBeInstanceOf(ContactDirectoryArchivedError);
    expect(directoryOf("w1")).toBeNull();

    await updateContactDirectory({
      organizationId: ORG,
      directoryId: "d1",
      workspaceIds: ["w1"],
      isArchived: false,
    });

    expect(directoryOf("w1")).toBe("d1");
    expect(directories[0].isArchived).toBe(false);
  });

  test("answers not found for a directory of another organization", async () => {
    setup({ ws: [], dirs: [dir("dx", { organizationId: OTHER_ORG })] });

    await expect(
      updateContactDirectory({ organizationId: ORG, directoryId: "dx", name: "Mine now" })
    ).rejects.toBeInstanceOf(ContactDirectoryNotFoundError);
  });
});

describe("getSharedContactDirectoryName", () => {
  test("names the directory only when two or more workspaces use it", async () => {
    db.workspace.findUnique.mockResolvedValueOnce({
      contactDirectory: { name: "Northwind EU", _count: { workspaces: 2 } },
    });
    await expect(getSharedContactDirectoryName("w1")).resolves.toBe("Northwind EU");

    db.workspace.findUnique.mockResolvedValueOnce({
      contactDirectory: { name: "Solo", _count: { workspaces: 1 } },
    });
    await expect(getSharedContactDirectoryName("w1")).resolves.toBeNull();

    db.workspace.findUnique.mockResolvedValueOnce({ contactDirectory: null });
    await expect(getSharedContactDirectoryName("w1")).resolves.toBeNull();
  });
});
