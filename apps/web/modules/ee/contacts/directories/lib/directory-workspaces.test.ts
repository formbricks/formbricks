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

/**
 * The join's segment reads, in order: the directoryless public segments, the titles already held for the
 * renamed ones (only when some title is a survey id), then the directory's titles for the others.
 */
const givenSegments = ({
  orphans,
  held = [],
  taken = [],
}: {
  orphans: TSegmentRow[];
  held?: string[];
  taken?: string[];
}) => {
  tx.segment.findMany.mockImplementation(async ({ where }: { where: Record<string, unknown> }) => {
    if (where.isPrivate === false) return orphans;
    if ("OR" in where) return held.map((title) => ({ title }));
    return taken.map((title) => ({ title }));
  });
};

const join = () =>
  addWorkspacesToDirectory(tx as unknown as Prisma.TransactionClient, {
    organizationId: "org",
    directoryId: DIRECTORY,
    workspaceIds: [WORKSPACE],
    locked: [{ id: WORKSPACE, contactDirectoryId: null }],
  });

/** The (id, title) pairs of the one rename statement, from its VALUES list. */
const renamedRows = (): [string, string][] => {
  expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
  const [, directoryId, values] = tx.$executeRaw.mock.calls[0] as [unknown, string, Prisma.Sql];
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
  test("renames a segment titled with a survey id of the organization to `<title>-<segment id>`, in one statement", async () => {
    givenSegments({
      orphans: [
        { id: "seg-1", title: "survey-x" },
        { id: "seg-2", title: "survey-y" },
      ],
    });
    tx.survey.findMany.mockResolvedValue([{ id: "survey-x" }, { id: "survey-y" }]);

    await join();

    expect(tx.survey.findMany).toHaveBeenCalledWith({
      where: {
        id: { in: ["survey-x", "survey-y"] },
        workspace: { organization: { contactDirectories: { some: { id: DIRECTORY } } } },
      },
      select: { id: true },
    });
    expect(renamedRows()).toEqual([
      ["seg-1", "survey-x-seg-1"],
      ["seg-2", "survey-y-seg-2"],
    ]);
    expect(tx.segment.findMany).toHaveBeenCalledWith({
      where: {
        title: { in: ["survey-x-seg-1", "survey-y-seg-2"] },
        OR: [{ directoryId: DIRECTORY }, { workspaceId: { in: [WORKSPACE] } }],
      },
      select: { title: true },
    });
  });

  test("gives a new title already held in the directory or a joining workspace a random suffix", async () => {
    givenSegments({ orphans: [{ id: "seg-1", title: "survey-x" }], held: ["survey-x-seg-1"] });
    tx.survey.findMany.mockResolvedValue([{ id: "survey-x" }]);

    await join();

    const [[id, title]] = renamedRows();
    expect(id).toBe("seg-1");
    expect(title).toMatch(/^survey-x-seg-1-[a-z0-9]+$/);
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

    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.segment.updateMany).toHaveBeenLastCalledWith({
      where: { id: { in: ["seg-free", "seg-dup-1"] } },
      data: { directoryId: DIRECTORY },
    });
  });

  test("leaves every other segment out when the directory holds all their titles", async () => {
    givenSegments({ orphans: [{ id: "seg-taken", title: "VIP" }], taken: ["VIP"] });

    await join();

    expect(tx.segment.updateMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: { in: expect.anything() } } })
    );
  });
});
