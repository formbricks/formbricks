import { beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { addWorkspacesToDirectory } from "./directory-workspaces";

vi.mock("server-only", () => ({}));

const DIRECTORY = "directory-d";
const WORKSPACE = "workspace-w";

type TSegmentRow = { id: string; title: string };

const tx = {
  contact: { groupBy: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn() },
  workspace: { updateMany: vi.fn() },
  contactAttributeKey: { updateMany: vi.fn(), findMany: vi.fn() },
  survey: { findMany: vi.fn() },
  segment: { updateMany: vi.fn(), findMany: vi.fn() },
  $executeRaw: vi.fn(),
};

/** The join's segment reads: the directoryless public segments, then the directory's titles among the others. */
const givenSegments = ({ orphans, taken = [] }: { orphans: TSegmentRow[]; taken?: string[] }) => {
  tx.segment.findMany.mockImplementation(async ({ where }: { where: Record<string, unknown> }) =>
    where.isPrivate === false ? orphans : taken.map((title) => ({ title }))
  );
};

const join = () =>
  addWorkspacesToDirectory(tx as unknown as Prisma.TransactionClient, {
    organizationId: "org",
    directoryId: DIRECTORY,
    workspaceIds: [WORKSPACE],
    locked: [{ id: WORKSPACE, contactDirectoryId: null }],
  });

/** Only incoming public segments use a VALUES list. Existing shared titles are freed in place. */
const publicAdoptions = () =>
  tx.$executeRaw.mock.calls.filter(([sql]) =>
    (sql as TemplateStringsArray).join("").includes("FROM (VALUES")
  );

/** The (id, title) pairs of the one rename statement, from its VALUES list. */
const renamedRows = (): [string, string][] => {
  const calls = publicAdoptions();
  expect(calls).toHaveLength(1);
  const [, directoryId, values] = calls[0] as [unknown, string, Prisma.Sql];
  expect(directoryId).toBe(DIRECTORY);
  const flat = values.values as string[];
  return Array.from({ length: flat.length / 2 }, (_, i) => [flat[2 * i], flat[2 * i + 1]]);
};

beforeEach(() => {
  vi.clearAllMocks();
  tx.contact.groupBy.mockResolvedValue([]);
  tx.contactAttributeKey.findMany.mockResolvedValue([]);
  tx.survey.findMany.mockResolvedValue([]);
});

describe("addWorkspacesToDirectory: directoryless public segments (ENG-7561)", () => {
  test("renames each segment titled with a survey id of the organization to `<title>-<random id>`, in one statement", async () => {
    givenSegments({
      orphans: [
        { id: "seg-1", title: "survey-x" },
        { id: "seg-2", title: "survey-x" },
      ],
    });
    tx.survey.findMany.mockResolvedValue([{ id: "survey-x" }]);

    await join();

    expect(tx.survey.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["survey-x"] },
        workspace: { organization: { contactDirectories: { some: { id: DIRECTORY } } } },
      },
      select: { id: true },
    });
    const rows = renamedRows();
    expect(rows.map(([id]) => id)).toEqual(["seg-1", "seg-2"]);
    for (const [, title] of rows) expect(title).toMatch(/^survey-x-[a-z0-9]{24}$/);
    expect(rows[0][1]).not.toBe(rows[1][1]);
    // Nothing else is moved: the renamed segments aren't adopted a second time under their old titles.
    expect(tx.segment.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: expect.anything() } } })
    );
  });

  test("adopts the other segments under their titles unless the directory holds one, the first of a pair only", async () => {
    givenSegments({
      orphans: [
        { id: "seg-free", title: "Power users" },
        { id: "seg-taken", title: "VIP" },
        { id: "seg-dup-1", title: "Churned" },
        { id: "seg-dup-2", title: "Churned" },
      ],
      taken: ["VIP"],
    });

    await join();

    expect(publicAdoptions()).toHaveLength(0);
    expect(tx.segment.findMany).toHaveBeenCalledWith({
      where: { directoryId: DIRECTORY, title: { in: ["Power users", "VIP", "Churned", "Churned"] } },
      select: { title: true },
    });
    expect(tx.segment.updateMany).toHaveBeenLastCalledWith({
      where: { id: { in: ["seg-free", "seg-dup-1"] } },
      data: { directoryId: DIRECTORY },
    });
  });

  test("sends no adopt write when the directory holds every title", async () => {
    givenSegments({ orphans: [{ id: "seg-taken", title: "VIP" }], taken: ["VIP"] });

    await join();

    expect(tx.segment.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: expect.anything() } } })
    );
  });
});
