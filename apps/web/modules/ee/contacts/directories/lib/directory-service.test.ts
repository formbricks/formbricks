import { beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { CONTACT_DIRECTORY_TARGETED_SURVEYS_LIMIT } from "./constants";
import {
  ContactDirectoryArchiveHasWorkspacesError,
  ContactDirectoryArchivedError,
  ContactDirectoryNameRequiredError,
  ContactDirectoryNameTakenError,
  ContactDirectoryNotFoundError,
  ContactDirectoryPauseUnwritableSurveysError,
  ContactDirectoryWorkspaceHasTargetedSurveysError,
  ContactDirectoryWorkspacesInOtherDirectoryError,
  ContactDirectoryWorkspacesNotFoundError,
} from "./directory-errors";
import {
  createContactDirectory,
  getContactDirectory,
  getSharedContactDirectoryName,
  listContactDirectories,
  updateContactDirectory,
} from "./directory-service";
import {
  getContactDirectoryTargetedSurveys,
  unlinkWorkspaceFromContactDirectory,
} from "./directory-workspace-links";

vi.mock("server-only", () => ({}));

/**
 * One fake client serves as both `prisma` and the transaction client. It holds a tiny organization in
 * memory and answers the service's queries from it, so the tests read as "given these directories, this
 * happens". `log` records the order of locks and writes. The real queries (the targeted-survey filter,
 * the trigger) are covered by `directory-service.integration.test.ts`.
 */
const db = vi.hoisted(() => ({
  $transaction: vi.fn(),
  $queryRaw: vi.fn(),
  $executeRaw: vi.fn(),
  contactDirectory: { findMany: vi.fn(), findFirst: vi.fn(), create: vi.fn(), update: vi.fn() },
  contactAttributeKey: { createMany: vi.fn(), findMany: vi.fn(), updateMany: vi.fn() },
  workspace: { findMany: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() },
  contact: { groupBy: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
  segment: { findMany: vi.fn(), updateMany: vi.fn() },
  survey: { findMany: vi.fn(), updateManyAndReturn: vi.fn() },
}));

vi.mock("@formbricks/database", () => ({ prisma: db }));

const ORG = "clorg000000000000000000000";
const CREATED_AT = new Date("2026-11-01T09:00:00.000Z");
const UPDATED_AT = new Date("2026-11-02T10:30:00.000Z");
const OTHER_ORG = "clorg999999999999999999999";

type TWorkspaceRow = { id: string; name: string; organizationId: string; contactDirectoryId: string | null };
type TDirectoryRow = {
  id: string;
  organizationId: string;
  name: string;
  matchingKey: "email" | "userId";
  isArchived: boolean;
  contacts?: number;
};
/**
 * `targeted`: whether the survey matches the targeted-survey filter (the real filter runs in Postgres).
 * The visibility versions default to a settled row; a pair that differs is one the graph does not hold yet.
 */
type TSurveyRow = {
  id: string;
  name: string;
  workspaceId: string;
  targeted: boolean;
  status: string;
  visibilityVersion?: number;
  visibilityProjectedVersion?: number;
};

let workspaces: TWorkspaceRow[];
let directories: TDirectoryRow[];
let surveys: TSurveyRow[];
let log: string[];

const statement = (args: unknown[]) => {
  const [strings, ...values] = args as [TemplateStringsArray, ...unknown[]];
  const sql = Prisma.sql(strings, ...values);
  return { text: sql.sql.replace(/\s+/g, " "), values: sql.values as string[] };
};

const inIds = (where: unknown): string[] => (where as { in: string[] }).in;

const setup = ({
  ws,
  dirs,
  srv = [],
}: {
  ws: TWorkspaceRow[];
  dirs: TDirectoryRow[];
  srv?: TSurveyRow[];
}) => {
  workspaces = ws.map((w) => ({ ...w }));
  directories = dirs.map((d) => ({ ...d }));
  surveys = srv.map((s) => ({ ...s }));
  log = [];

  db.$transaction.mockImplementation(((fn: (client: typeof db) => unknown) => fn(db)) as never);

  db.$queryRaw.mockImplementation(async (...args: unknown[]) => {
    const { text, values } = statement(args);
    if (text.includes('FROM "Survey"')) {
      // The confirm step's capped list: the readable workspaces first (an administrator's predicate adds
      // no value), then the directory's workspaces, and last the per-workspace limit.
      const [readable, ...rest] = values as [string[], ...unknown[]];
      const workspaceIds = rest.slice(0, -1) as string[];
      const limit = Number(rest.at(-1));
      type TRow = {
        id: string | null;
        name: string | null;
        workspaceId: string;
        status: string;
        visible: boolean;
        totalCount: number;
        hiddenCount: number;
      };
      return workspaceIds.flatMap((workspaceId): TRow[] => {
        const ofWorkspace = surveys
          .filter((s) => s.targeted && s.workspaceId === workspaceId)
          .sort((x, y) => x.name.localeCompare(y.name) || x.id.localeCompare(y.id));
        const visible = readable.includes(workspaceId);
        const counts = {
          totalCount: ofWorkspace.length,
          hiddenCount: visible ? 0 : ofWorkspace.length,
        };
        const versions = ({
          visibilityVersion = 1,
          visibilityProjectedVersion = visibilityVersion,
        }: TSurveyRow) => ({ visibilityVersion, visibilityProjectedVersion });
        if (!visible) {
          return ofWorkspace.slice(0, 1).map((row) => ({
            id: null,
            name: null,
            workspaceId,
            status: row.status,
            visible,
            ...versions(row),
            ...counts,
          }));
        }
        return ofWorkspace.slice(0, limit).map((row) => ({
          id: row.id,
          name: row.name,
          workspaceId,
          status: row.status,
          visible,
          ...versions(row),
          ...counts,
        }));
      });
    }
    const [organizationId, ...ids] = values;
    if (text.includes('FROM "Workspace"')) {
      log.push(`lock workspaces ${ids.join(",")}`);
      return workspaces
        .filter((w) => w.organizationId === organizationId && ids.includes(w.id))
        .map(({ id, contactDirectoryId }) => ({ id, contactDirectoryId }));
    }
    if (text.includes('FROM "ContactDirectory"')) {
      log.push(`lock directory ${ids.join(",")}`);
      return directories
        .filter((d) => d.organizationId === organizationId && ids.includes(d.id))
        .map(({ id, name, isArchived }) => ({ id, name, isArchived, updatedAt: UPDATED_AT }));
    }
    throw new Error(`Unexpected SQL: ${text}`);
  });

  const publicDirectory = ({ id, organizationId, name, matchingKey, isArchived }: TDirectoryRow) => ({
    id,
    organizationId,
    name,
    matchingKey,
    isArchived,
    createdAt: CREATED_AT,
    updatedAt: UPDATED_AT,
  });
  db.contactDirectory.findMany.mockImplementation(async ({ where }: { where: { organizationId: string } }) =>
    directories.filter((d) => d.organizationId === where.organizationId).map(publicDirectory)
  );
  db.contactDirectory.findFirst.mockImplementation(
    async ({ where }: { where: { id?: string; organizationId: string; name?: unknown } }) => {
      // The case-insensitive name check: no clash in these tests.
      if (where.name) return null;
      const found = directories.find((d) => d.id === where.id && d.organizationId === where.organizationId);
      return found ? publicDirectory(found) : null;
    }
  );
  db.contactDirectory.create.mockImplementation(
    async ({ data }: { data: Omit<TDirectoryRow, "id" | "isArchived"> }) => {
      log.push("create directory");
      const created = { id: "clnewdir00000000000000000", isArchived: false, ...data };
      directories.push(created);
      return { id: created.id };
    }
  );
  db.contactDirectory.update.mockImplementation(
    async ({ where, data }: { where: { id: string }; data: { name: string; isArchived: boolean } }) => {
      log.push(`update directory ${where.id} ${JSON.stringify(data)}`);
      Object.assign(directories.find((d) => d.id === where.id)!, data);
      return { id: where.id };
    }
  );
  db.contactAttributeKey.createMany.mockResolvedValue({ count: 5 });
  // Rows a previous-release pod wrote for a workspace with no directory: none here (integration test).
  db.contactAttributeKey.findMany.mockResolvedValue([]);
  db.contactAttributeKey.updateMany.mockResolvedValue({ count: 0 });
  db.segment.findMany.mockResolvedValue([]);
  db.segment.updateMany.mockResolvedValue({ count: 0 });
  db.contact.updateMany.mockResolvedValue({ count: 0 });
  db.contact.findFirst.mockResolvedValue(null);
  db.contact.groupBy.mockImplementation(async ({ where }: { where: { directoryId: unknown } }) =>
    // `directoryId: null` asks for a joining workspace's directoryless contacts: none here (integration test).
    where.directoryId === null
      ? []
      : directories
          .filter((d) => inIds(where.directoryId).includes(d.id) && (d.contacts ?? 0) > 0)
          .map((d) => ({ directoryId: d.id, _count: { _all: d.contacts } }))
  );

  db.workspace.findMany.mockImplementation(
    async ({ where }: { where: { organizationId?: string; contactDirectoryId?: string } }) =>
      workspaces
        .filter((w) =>
          where.contactDirectoryId === undefined
            ? w.organizationId === where.organizationId
            : w.contactDirectoryId === where.contactDirectoryId
        )
        .map(({ id, name, contactDirectoryId }) => ({ id, name, contactDirectoryId }))
  );
  db.workspace.updateMany.mockImplementation(
    async ({
      where,
      data,
    }: {
      where: { id: unknown; contactDirectoryId: string | null };
      data: { contactDirectoryId: string | null };
    }) => {
      const matches = workspaces.filter(
        (w) => inIds(where.id).includes(w.id) && w.contactDirectoryId === where.contactDirectoryId
      );
      log.push(`set ${matches.map((w) => w.id).join(",")} to ${data.contactDirectoryId}`);
      for (const w of matches) w.contactDirectoryId = data.contactDirectoryId;
      return { count: matches.length };
    }
  );

  db.survey.findMany.mockImplementation(async ({ where }: { where: { workspaceId: unknown } }) =>
    surveys
      .filter((s) => s.targeted && inIds(where.workspaceId).includes(s.workspaceId))
      .map(({ id, name, workspaceId, status }) => ({ id, name, workspaceId, status }))
  );
  db.survey.updateManyAndReturn.mockImplementation(
    async ({ where, data }: { where: { workspaceId: unknown }; data: { status: string } }) => {
      const paused = surveys.filter(
        (s) => s.targeted && s.status !== "completed" && inIds(where.workspaceId).includes(s.workspaceId)
      );
      log.push(`pause ${paused.map(({ id }) => id).join(",")}`);
      for (const s of paused) s.status = data.status;
      return paused.map(({ id }) => ({ id }));
    }
  );
};

const ws = (id: string, contactDirectoryId: string | null, organizationId = ORG): TWorkspaceRow => ({
  id,
  name: `Workspace ${id}`,
  organizationId,
  contactDirectoryId,
});

const dir = (id: string, extra: Partial<TDirectoryRow> = {}): TDirectoryRow => ({
  id,
  organizationId: ORG,
  name: `Directory ${id}`,
  matchingKey: "email",
  isArchived: false,
  ...extra,
});

const survey = (id: string, workspaceId: string, targeted = true): TSurveyRow => ({
  id,
  name: `Survey ${id}`,
  workspaceId,
  targeted,
  status: "inProgress",
});

const directoryOf = (workspaceId: string) => workspaces.find((w) => w.id === workspaceId)?.contactDirectoryId;

beforeEach(() => vi.clearAllMocks());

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

/** An organization administrator, who sees every survey, reading `readableWorkspaceIds`. */
const viewerOf =
  (
    readableWorkspaceIds: string[],
    readableSurveyIds: ((ids: ReadonlyArray<string>) => Promise<ReadonlySet<string>>) | null = null
  ) =>
  async () => ({
    actor: { enforced: true, isOrganizationAdmin: true, kind: "user" as const, userId: "u1" },
    readableWorkspaceIds,
    readableSurveyIds,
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
    const readableSurveyIds = async (ids: ReadonlyArray<string>) => new Set(ids.filter((id) => id === "s2"));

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
    const readableSurveyIds = async (): Promise<ReadonlySet<string>> => {
      throw new Error("the graph must not be asked about a row still being projected");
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
