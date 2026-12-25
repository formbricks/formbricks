import {
  ORG,
  OTHER_ORG,
  db,
  dir,
  directoryOf,
  setup,
  statement,
  survey,
  ws,
} from "./__mocks__/directory-service-setup";
import { describe, expect, test } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT } from "./constants";
import {
  ContactDirectoryNameTakenError,
  ContactDirectoryPauseUnwritableSurveysError,
  ContactDirectoryWorkspaceHasTargetedSurveysError,
  ContactDirectoryWorkspacesInOtherDirectoryError,
  ContactDirectoryWorkspacesNotFoundError,
} from "./directory-errors";
import { createContactDirectory, getContactDirectory, listContactDirectories } from "./directory-service";
import {
  getContactDirectoryTargetedSurveys,
  unlinkWorkspaceFromContactDirectory,
} from "./directory-workspace-links";

/** An organization administrator, who sees every survey, reading `readableWorkspaceIds`. */
const viewerOf =
  (
    readableWorkspaceIds: string[],
    readableSurveyIds: ((ids: ReadonlyArray<string>) => Promise<ReadonlySet<string>>) | null = null
  ) =>
  () =>
    Promise.resolve({
      actor: { enforced: true, isOrganizationAdmin: true, kind: "user" as const, userId: "u1" },
      readableWorkspaceIds,
      readableSurveyIds,
    });

describe("listContactDirectories", () => {
  test("lists every directory, archived ones included, with its workspaces, contacts and status", async () => {
    setup({
      ws: [ws("w1", "d1"), ws("w2", "d1"), ws("w3", null)],
      dirs: [
        dir("d1", { name: "Northwind EU", contacts: 18402 }),
        dir("d2", { matchingKey: "userId", isArchived: true, contacts: 3 }),
      ],
    });

    const list = await listContactDirectories(ORG);

    expect(list.directories).toEqual([
      {
        id: "d1",
        organizationId: ORG,
        name: "Northwind EU",
        matchingKey: "email",
        isArchived: false,
        workspaces: [
          { id: "w1", name: "Workspace w1" },
          { id: "w2", name: "Workspace w2" },
        ],
        contactCount: 18402,
        createdAt: "2026-11-01T09:00:00.000Z",
        updatedAt: "2026-11-02T10:30:00.000Z",
      },
      {
        id: "d2",
        organizationId: ORG,
        name: "Directory d2",
        matchingKey: "userId",
        isArchived: true,
        workspaces: [],
        contactCount: 3,
        createdAt: "2026-11-01T09:00:00.000Z",
        updatedAt: "2026-11-02T10:30:00.000Z",
      },
    ]);
    expect(list.workspaces).toContainEqual({ id: "w3", name: "Workspace w3", directoryId: null });
  });
});

describe("getContactDirectory", () => {
  test("returns one directory of the organization, and nothing for another organization's", async () => {
    setup({
      ws: [ws("w1", "d1")],
      dirs: [dir("d1", { name: "EU" }), dir("dx", { organizationId: OTHER_ORG })],
    });

    await expect(getContactDirectory(ORG, "d1")).resolves.toMatchObject({ id: "d1", name: "EU" });
    await expect(getContactDirectory(ORG, "dx")).resolves.toBeNull();
  });
});

describe("getContactDirectoryTargetedSurveys", () => {
  test("lists each workspace of the directory with its targeted surveys, scheduled ones named so", async () => {
    setup({
      ws: [ws("w1", "d1"), ws("w2", "d1"), ws("w3", "d2")],
      dirs: [dir("d1"), dir("d2")],
      srv: [
        survey("s1", "w1"),
        { ...survey("s2", "w1"), status: "paused" },
        survey("s3", "w1", false),
        survey("s4", "w3"),
      ],
    });

    await expect(getContactDirectoryTargetedSurveys(ORG, "d1", viewerOf(["w1", "w2"]))).resolves.toEqual({
      workspaces: [
        {
          workspaceId: "w1",
          surveys: [
            { id: "s1", name: "Survey s1", status: "inProgress" },
            { id: "s2", name: "Survey s2", status: "scheduled" },
          ],
          totalCount: 2,
          hiddenCount: 0,
        },
        { workspaceId: "w2", surveys: [], totalCount: 0, hiddenCount: 0 },
      ],
    });
  });

  test("names no survey of a workspace the viewer can't read, and counts them", async () => {
    setup({
      ws: [ws("w1", "d1")],
      dirs: [dir("d1")],
      srv: [survey("s1", "w1"), survey("s2", "w1")],
    });

    await expect(getContactDirectoryTargetedSurveys(ORG, "d1", viewerOf([]))).resolves.toEqual({
      workspaces: [{ workspaceId: "w1", surveys: [], totalCount: 2, hiddenCount: 2 }],
    });
  });

  test("counts a settled survey the graph denies as hidden, and names it not", async () => {
    setup({
      ws: [ws("w1", "d1")],
      dirs: [dir("d1")],
      srv: [survey("s1", "w1"), survey("s2", "w1")],
    });

    // The SQL predicate admits both; the graph confirms only s2 (a projection bug behind the first).
    const readableSurveyIds = (ids: ReadonlyArray<string>) =>
      Promise.resolve(new Set(ids.filter((id) => id === "s2")));

    await expect(
      getContactDirectoryTargetedSurveys(ORG, "d1", viewerOf(["w1"], readableSurveyIds))
    ).resolves.toEqual({
      workspaces: [
        {
          workspaceId: "w1",
          surveys: [{ id: "s2", name: "Survey s2", status: "inProgress" }],
          totalCount: 2,
          hiddenCount: 1,
        },
      ],
    });
  });

  test("does not wait on the graph for a survey whose visibility change is still being projected", async () => {
    setup({
      ws: [ws("w1", "d1")],
      dirs: [dir("d1")],
      // A stored change the graph has not acknowledged: decided from PostgreSQL facts, as the list does.
      srv: [{ ...survey("s1", "w1"), visibilityVersion: 2, visibilityProjectedVersion: 1 }],
    });
    const readableSurveyIds = (): Promise<ReadonlySet<string>> => {
      return Promise.reject(new Error("the graph must not be asked about a row still being projected"));
    };

    await expect(
      getContactDirectoryTargetedSurveys(ORG, "d1", viewerOf(["w1"], readableSurveyIds))
    ).resolves.toEqual({
      workspaces: [
        {
          workspaceId: "w1",
          surveys: [{ id: "s1", name: "Survey s1", status: "inProgress" }],
          totalCount: 1,
          hiddenCount: 0,
        },
      ],
    });
  });

  test("lists at most the limit per workspace and counts them all", async () => {
    const many = Array.from({ length: CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT + 3 }, (_, index) =>
      survey(`s${String(index).padStart(3, "0")}`, "w1")
    );
    setup({ ws: [ws("w1", "d1")], dirs: [dir("d1")], srv: many });

    const targeted = await getContactDirectoryTargetedSurveys(ORG, "d1", viewerOf(["w1"]));

    expect(targeted?.workspaces[0].surveys).toHaveLength(CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT);
    expect(targeted?.workspaces[0].totalCount).toBe(CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT + 3);
  });

  test("answers nothing for another organization's directory", async () => {
    setup({ ws: [], dirs: [dir("dx", { organizationId: OTHER_ORG })] });

    await expect(getContactDirectoryTargetedSurveys(ORG, "dx", viewerOf([]))).resolves.toBeNull();
  });
});

describe("unlinkWorkspaceFromContactDirectory without a choice for targeted surveys", () => {
  const unlink = async (workspaceId: string, readableWorkspaceIds: string[]) =>
    unlinkWorkspaceFromContactDirectory({
      organizationId: ORG,
      directoryId: "d1",
      workspaceId,
      viewer: await viewerOf(readableWorkspaceIds)(),
    });
  const surveyStatements = () =>
    db.$queryRaw.mock.calls.filter((args) => statement(args).text.includes('FROM "Survey"'));

  test("refuses, naming at most the limit and counting them all, from the preview's one statement", async () => {
    const many = Array.from({ length: CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT + 2 }, (_, index) =>
      survey(`s${String(index).padStart(3, "0")}`, "w2")
    );
    setup({ ws: [ws("w1", "d1"), ws("w2", "d1")], dirs: [dir("d1")], srv: many });

    const refusal = await unlink("w2", ["w2"]).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(ContactDirectoryWorkspaceHasTargetedSurveysError);
    const {
      workspaceId,
      surveys: named,
      totalCount,
      hiddenCount,
    } = refusal as ContactDirectoryWorkspaceHasTargetedSurveysError;
    expect(workspaceId).toBe("w2");
    expect(named).toHaveLength(CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT);
    expect(named[0]).toEqual({ id: "s000", name: "Survey s000", status: "inProgress" });
    expect({ totalCount, hiddenCount }).toEqual({
      totalCount: CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT + 2,
      hiddenCount: 0,
    });
    // Counts and names share one snapshot: one statement, no separate count.
    expect(surveyStatements()).toHaveLength(1);
    expect(directoryOf("w2")).toBe("d1");
  });

  test("names none of the surveys the viewer can't read, and counts them as hidden", async () => {
    setup({
      ws: [ws("w1", "d1"), ws("w2", "d1")],
      dirs: [dir("d1")],
      srv: [survey("s1", "w2"), { ...survey("s2", "w2"), status: "paused" }],
    });

    const refusal = await unlink("w2", []).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(ContactDirectoryWorkspaceHasTargetedSurveysError);
    expect(refusal).toMatchObject({ surveys: [], totalCount: 2, hiddenCount: 2 });
    expect(directoryOf("w2")).toBe("d1");
  });

  test("unlinks a workspace no survey targets the directory from", async () => {
    setup({
      ws: [ws("w1", "d1"), ws("w2", "d1")],
      dirs: [dir("d1")],
      srv: [survey("s1", "w1"), survey("s2", "w2", false)],
    });

    await unlink("w2", ["w2"]);

    expect(directoryOf("w2")).toBeNull();
  });
});

describe("unlinkWorkspaceFromContactDirectory with targetedSurveys=pause", () => {
  const unlink = async (workspaceId: string, readableWorkspaceIds: string[]) =>
    unlinkWorkspaceFromContactDirectory({
      organizationId: ORG,
      directoryId: "d1",
      workspaceId,
      targetedSurveys: "pause",
      viewer: await viewerOf(readableWorkspaceIds)(),
    });

  test("refuses while a survey it would pause is one the viewer can't write, and writes nothing", async () => {
    setup({ ws: [ws("w1", "d1"), ws("w2", "d1")], dirs: [dir("d1")], srv: [survey("s1", "w2")] });

    await expect(unlink("w2", [])).rejects.toBeInstanceOf(ContactDirectoryPauseUnwritableSurveysError);

    expect(db.survey.updateManyAndReturn).not.toHaveBeenCalled();
    expect(directoryOf("w2")).toBe("d1");
  });

  test("pauses the targeted surveys when the viewer can write each of them", async () => {
    setup({ ws: [ws("w1", "d1"), ws("w2", "d1")], dirs: [dir("d1")], srv: [survey("s1", "w2")] });

    const saved = await unlink("w2", ["w2"]);

    expect(saved.next.pausedSurveyIds).toEqual(["s1"]);
    expect(directoryOf("w2")).toBeNull();
  });
});

describe("createContactDirectory", () => {
  test.each(["email", "userId"] as const)(
    "gives a %s directory the five default keys, with no externalId",
    async (matchingKey) => {
      setup({ ws: [ws("w1", null)], dirs: [] });

      await createContactDirectory({ organizationId: ORG, name: "EU", matchingKey, workspaceIds: ["w1"] });

      const { data } = db.contactAttributeKey.createMany.mock.calls[0][0];
      expect((data as { key: string }[]).map(({ key }) => key)).toEqual([
        "userId",
        "email",
        "firstName",
        "lastName",
        "language",
      ]);
      expect(directoryOf("w1")).toBe("clnewdir00000000000000000");
    }
  );

  // Decision 3: no implicit move, and so no implicit delete of the directory it would leave.
  test("refuses a workspace that uses another directory, and leaves that directory alone", async () => {
    setup({ ws: [ws("w1", null), ws("w2", "d1")], dirs: [dir("d1")] });

    const attempt = createContactDirectory({
      organizationId: ORG,
      name: "EU",
      matchingKey: "email",
      workspaceIds: ["w1", "w2"],
    });

    await expect(attempt).rejects.toBeInstanceOf(ContactDirectoryWorkspacesInOtherDirectoryError);
    await expect(attempt).rejects.toMatchObject({ workspaceIds: ["w2"] });
    expect(db.workspace.updateMany).not.toHaveBeenCalled();
    expect(directoryOf("w2")).toBe("d1");
  });

  test("refuses a workspace of another organization as if it did not exist", async () => {
    setup({ ws: [ws("w1", null, OTHER_ORG)], dirs: [] });

    await expect(
      createContactDirectory({ organizationId: ORG, name: "EU", matchingKey: "email", workspaceIds: ["w1"] })
    ).rejects.toBeInstanceOf(ContactDirectoryWorkspacesNotFoundError);
  });

  test("reports a name the organization already uses", async () => {
    setup({ ws: [ws("w1", null)], dirs: [] });
    db.contactDirectory.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
        code: "P2002",
        clientVersion: "test",
      })
    );

    await expect(
      createContactDirectory({ organizationId: ORG, name: "EU", matchingKey: "email", workspaceIds: ["w1"] })
    ).rejects.toBeInstanceOf(ContactDirectoryNameTakenError);
  });
});
