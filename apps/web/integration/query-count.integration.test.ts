import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import {
  countQueries,
  countQueriesCold,
  describeStatements,
  freezeMonotonicClock,
  normaliseStatement,
  resetToCold,
} from "@/integration/query-count";
import { resetDb } from "@/integration/reset-db";

freezeMonotonicClock();

/**
 * Proves the query counter (`query-count.ts`) against the real database, so the path tests built on it
 * count what they claim (ENG-3802). If Prisma changes how it reports statements, this file fails first.
 */

const seedTags = async (count: number): Promise<{ organizationId: string; workspaceId: string }> => {
  const organization = await prisma.organization.create({ data: { name: "Query count" } });
  const { workspaceId } = await createWorkspaceWithContactDirectory(organization.id);
  await prisma.tag.createMany({
    data: Array.from({ length: count }, (_, index) => ({ name: `tag-${index}`, workspaceId })),
  });
  return { organizationId: organization.id, workspaceId };
};

/** Deliberately per row: one lookup per tag, awaited in turn. The shape every path test must catch. */
const readTagsOneByOne = async (workspaceId: string) => {
  const ids = await prisma.tag.findMany({ where: { workspaceId }, select: { id: true } });
  const tags = [];
  for (const { id } of ids) {
    tags.push(await prisma.tag.findUnique({ where: { id }, select: { id: true, name: true } }));
  }
  return tags;
};

describe("query counter", () => {
  beforeEach(async () => {
    await resetDb();
  });

  test("counts one findMany as one statement", async () => {
    const { workspaceId } = await seedTags(3);

    const { result, count, statements } = await countQueries(() =>
      prisma.tag.findMany({ where: { workspaceId } })
    );

    expect(result).toHaveLength(3);
    expect(count).toBe(1);
    expect(statements[0]).toMatch(/^SELECT .* FROM "public"\."Tag"/);
  });

  test("counts a two-level include as one statement per level", async () => {
    const { organizationId } = await seedTags(3);

    const { result, count } = await countQueries(() =>
      prisma.organization.findUnique({
        where: { id: organizationId },
        include: { workspaces: { include: { tags: true } } },
      })
    );

    expect(result?.workspaces[0].tags).toHaveLength(3);
    // Organization, then its workspaces, then their tags: Prisma loads each relation level with its own
    // query, not one per parent row.
    expect(count).toBe(3);
  });

  test("counts an interactive transaction's data statements and leaves out BEGIN and COMMIT", async () => {
    const { workspaceId } = await seedTags(0);

    const { result, count, statements } = await countQueries(() =>
      prisma.$transaction(async (tx) => {
        await tx.tag.create({ data: { name: "in-transaction", workspaceId } });
        return tx.tag.count({ where: { workspaceId } });
      })
    );

    expect(result).toBe(1);
    expect(count).toBe(2);
    expect(statements.some((sql) => /^\s*(BEGIN|COMMIT|ROLLBACK)/i.test(sql))).toBe(false);
  });

  test("records nothing for a statement that fails", async () => {
    // Prisma emits a query event only once a statement has succeeded. A failing statement is still a
    // round trip, so a path that retries on errors is undercounted; none of the measured paths does.
    const { workspaceId } = await seedTags(1);

    const { result, count } = await countQueries(() =>
      prisma.tag.create({ data: { name: "tag-0", workspaceId } }).then(
        () => "created",
        (error: unknown) => (error as { code?: string }).code
      )
    );

    expect(result).toBe("P2002");
    expect(count).toBe(0);
  });

  test("does not count the setup before the measure, and refuses a second measure inside the first", async () => {
    const { workspaceId } = await seedTags(2);
    await prisma.tag.findMany({ where: { workspaceId } });

    const { count } = await countQueries(() => prisma.tag.count({ where: { workspaceId } }));
    expect(count).toBe(1);

    await expect(
      countQueries(() => countQueries(() => prisma.tag.count({ where: { workspaceId } })))
    ).rejects.toThrow(/another measure is still open/);
  });

  test("canary: a per-row loop grows with the row count", async () => {
    const small = await seedTags(5);
    const fewer = await countQueriesCold(() => readTagsOneByOne(small.workspaceId));
    const large = await seedTags(50);
    const more = await countQueriesCold(() => readTagsOneByOne(large.workspaceId));

    expect(fewer.result).toHaveLength(5);
    expect(more.result).toHaveLength(50);
    expect(fewer.count).toBe(6);
    expect(more.count).toBe(51);
    // The grouped description leads with the repeated statement, which is what a failure shows.
    expect(describeStatements(more.statements).split("\n")[0]).toMatch(/^\s+50× SELECT .*"Tag"/);
  });

  test("canary: a Promise.all of findUnique is batched, so it hides the per-row shape", async () => {
    // Why the canary above loops: Prisma's dataloader folds concurrent findUnique calls into one query.
    const { workspaceId } = await seedTags(5);
    const ids = await prisma.tag.findMany({ where: { workspaceId }, select: { id: true } });

    const { result, count } = await countQueries(() =>
      Promise.all(ids.map(({ id }) => prisma.tag.findUnique({ where: { id } })))
    );

    expect(result).toHaveLength(5);
    expect(count).toBe(1);
  });
});

describe("statement normalisation", () => {
  test("reads two runs of one statement as the same text", () => {
    expect(normaliseStatement('SELECT * FROM "Tag" WHERE "id" IN ($1,$2,$3) LIMIT $4')).toBe(
      normaliseStatement('SELECT *\n  FROM "Tag" WHERE "id" IN ($7, $8) LIMIT $9')
    );
  });
});

describe("cold reset", () => {
  test("refuses to flush a Redis database other than the harness's", async () => {
    const original = process.env.REDIS_URL;
    process.env.REDIS_URL = "redis://localhost:6379/0#/15";
    try {
      await expect(resetToCold()).rejects.toThrow(/REDIS_URL is not database 15 on this machine/);
    } finally {
      process.env.REDIS_URL = original;
    }
  });
});
