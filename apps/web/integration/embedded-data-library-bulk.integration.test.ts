import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { countQueries, expectFlatQueryCount } from "@/integration/query-count";
import { resetDb } from "@/integration/reset-db";
import { buildVisibleSurveyWhere } from "@/lib/survey/visibility/predicate";
import {
  createSharedEmbeddedData,
  getSharedEmbeddedDataWithUsage,
  promoteEmbeddedDataToShared,
} from "@/modules/embedded-data/lib/library";
import { bulkCreateSharedEmbeddedData } from "@/modules/embedded-data/lib/library-bulk-create";
import {
  EMBEDDED_DATA_LIBRARY_MAX_FIELDS,
  EMBEDDED_DATA_LIST_MAX_NAMED_SURVEYS,
} from "@/modules/embedded-data/limits";
import { EmbeddedDataKeyConflictError, EmbeddedDataLibraryFullError } from "@/modules/embedded-data/types";

/**
 * The library's bulk create, its cap and its list with usage against real Postgres (ENG-8404): that the
 * lock makes concurrent writers count each other's rows, that a stored JSON default compares equal to the
 * one sent again, and that the usage counts hold past the number of surveys the list names.
 */

const field = (key: string) => ({ key, name: key, source: "ingested" as const });

const seed = async () => {
  const organization = await prisma.organization.create({ data: { name: "Library Org" } });
  const [workspace, other] = await Promise.all([
    prisma.workspace.create({ data: { name: "A", organizationId: organization.id } }),
    prisma.workspace.create({ data: { name: "B", organizationId: organization.id } }),
  ]);
  return { workspaceId: workspace.id, otherWorkspaceId: other.id };
};

/** A library already holding all but `room` of the fields it may. */
const fillLibrary = (workspaceId: string, room: number) =>
  prisma.embeddedData.createMany({
    data: Array.from({ length: EMBEDDED_DATA_LIBRARY_MAX_FIELDS - room }, (_, index) => ({
      ...field(`filler_${String(index)}`),
      workspaceId,
    })),
  });

const countLibrary = (workspaceId: string) =>
  prisma.embeddedData.count({ where: { workspaceId, key: { not: null } } });

let ids: Awaited<ReturnType<typeof seed>>;
beforeEach(async () => {
  await resetDb();
  ids = await seed();
});

describe("bulk create (real Postgres)", () => {
  test("the same request twice creates once, whatever type the default has", async () => {
    const fields = [
      { ...field("text"), defaultValue: "free", description: "Plan" },
      { ...field("amount"), dataType: "number" as const, defaultValue: 1.5 },
      { ...field("flag"), dataType: "boolean" as const, defaultValue: false, locked: true },
      { ...field("since"), dataType: "date" as const, defaultValue: "2026-01-31" },
      field("bare"),
    ];

    const first = await bulkCreateSharedEmbeddedData(ids.workspaceId, fields);
    const second = await bulkCreateSharedEmbeddedData(ids.workspaceId, fields);

    expect(first.ok && first.rows.map(({ status }) => status)).toEqual(fields.map(() => "created"));
    expect(second.ok && second.rows.map(({ status }) => status)).toEqual(fields.map(() => "unchanged"));
    expect(first.ok && first.rows.map((row) => row.field.id)).toEqual(
      second.ok && second.rows.map((row) => row.field.id)
    );
    expect(await countLibrary(ids.workspaceId)).toBe(fields.length);
  });

  test("a key in another workspace is neither found nor touched", async () => {
    await createSharedEmbeddedData(ids.otherWorkspaceId, { ...field("plan"), name: "Theirs" });

    const result = await bulkCreateSharedEmbeddedData(ids.workspaceId, [field("plan")]);

    expect(result).toMatchObject({ ok: true, rows: [{ status: "created" }] });
    expect(
      await prisma.embeddedData.findFirst({ where: { workspaceId: ids.otherWorkspaceId } })
    ).toMatchObject({ name: "Theirs" });
  });

  test("two callers adding the same keys at once create each key once", async () => {
    const fields = Array.from({ length: 20 }, (_, index) => field(`key_${String(index)}`));

    const results = await Promise.all([
      bulkCreateSharedEmbeddedData(ids.workspaceId, fields),
      bulkCreateSharedEmbeddedData(ids.workspaceId, [...fields].reverse()),
    ]);

    const statuses = results.flatMap((result) => (result.ok ? result.rows.map(({ status }) => status) : []));
    expect(statuses.filter((status) => status === "created")).toHaveLength(20);
    expect(statuses.filter((status) => status === "unchanged")).toHaveLength(20);
    expect(await countLibrary(ids.workspaceId)).toBe(20);
  });
});

describe("the library's cap (real Postgres)", () => {
  test("concurrent creates and a promote can't take the library past it", async () => {
    await fillLibrary(ids.workspaceId, 3);
    const survey = await prisma.survey.create({ data: { name: "S", workspaceId: ids.workspaceId } });
    const local = await prisma.embeddedData.create({
      data: { name: "Own", source: "ingested", workspaceId: ids.workspaceId, surveyId: survey.id },
    });

    const results = await Promise.allSettled([
      bulkCreateSharedEmbeddedData(ids.workspaceId, [field("a1"), field("a2")]),
      bulkCreateSharedEmbeddedData(ids.workspaceId, [field("b1"), field("b2")]),
      createSharedEmbeddedData(ids.workspaceId, field("c1")),
      promoteEmbeddedDataToShared(local.id, ids.workspaceId, { key: "d1" }),
    ]);

    expect(await countLibrary(ids.workspaceId)).toBeLessThanOrEqual(EMBEDDED_DATA_LIBRARY_MAX_FIELDS);
    const refused = results.filter((result) => result.status === "rejected");
    expect(refused.length).toBeGreaterThan(0);
    for (const { reason } of refused) expect(reason).toBeInstanceOf(EmbeddedDataLibraryFullError);
  });

  test("a refused write leaves a full library, and the survey's field, as they were", async () => {
    await fillLibrary(ids.workspaceId, 1);
    const survey = await prisma.survey.create({ data: { name: "S", workspaceId: ids.workspaceId } });
    const own = {
      name: "Own",
      source: "ingested" as const,
      workspaceId: ids.workspaceId,
      surveyId: survey.id,
    };
    const [twice, local] = await Promise.all([
      prisma.embeddedData.create({ data: own }),
      prisma.embeddedData.create({ data: own }),
    ]);

    await expect(
      bulkCreateSharedEmbeddedData(ids.workspaceId, [field("a1"), field("a2")])
    ).rejects.toBeInstanceOf(EmbeddedDataLibraryFullError);
    expect(await countLibrary(ids.workspaceId)).toBe(EMBEDDED_DATA_LIBRARY_MAX_FIELDS - 1);

    // The same field promoted twice at once fills the last place; the later call finds it gone, not the library full.
    const promotes = await Promise.allSettled([
      promoteEmbeddedDataToShared(twice.id, ids.workspaceId, { key: "last" }),
      promoteEmbeddedDataToShared(twice.id, ids.workspaceId, { key: "last" }),
    ]);
    const refused = promotes.filter((result) => result.status === "rejected");
    expect(refused).toHaveLength(1);
    expect(refused[0].reason).toBeInstanceOf(ResourceNotFoundError);

    // A taken key says so, also when the library is full.
    const promoteLocal = (key: string) => promoteEmbeddedDataToShared(local.id, ids.workspaceId, { key });
    await expect(promoteLocal("last")).rejects.toMatchObject({ existingId: twice.id });
    await expect(createSharedEmbeddedData(ids.workspaceId, field("last"))).rejects.toBeInstanceOf(
      EmbeddedDataKeyConflictError
    );

    await expect(promoteLocal("fresh")).rejects.toBeInstanceOf(EmbeddedDataLibraryFullError);
    expect(await prisma.embeddedData.findUnique({ where: { id: local.id } })).toMatchObject({
      key: null,
      surveyId: survey.id,
    });
  });

  test("a full library leaves other workspaces and surveys' own fields alone", async () => {
    await fillLibrary(ids.workspaceId, 0);

    await expect(createSharedEmbeddedData(ids.workspaceId, field("one_more"))).rejects.toThrow(
      EmbeddedDataLibraryFullError
    );
    await expect(createSharedEmbeddedData(ids.otherWorkspaceId, field("one_more"))).resolves.toMatchObject({
      key: "one_more",
    });
  });
});

describe("the list with usage (real Postgres)", () => {
  test("names a capped number of visible surveys, and counts every other one right", async () => {
    const { workspaceId } = ids;
    const [reader, owner] = await Promise.all(
      ["reader", "owner"].map((name) =>
        prisma.user.create({ data: { name, email: `${name}@example.com`, locale: "en-US" } })
      )
    );
    const used = await createSharedEmbeddedData(workspaceId, field("used"));
    await createSharedEmbeddedData(workspaceId, field("unused"));
    const visible = EMBEDDED_DATA_LIST_MAX_NAMED_SURVEYS + 5;
    const surveys = await prisma.survey.createManyAndReturn({
      data: [
        // Created last name first, so naming them in id order would name the wrong ones.
        ...Array.from({ length: visible }, (_, index) => ({
          name: `Open ${String(visible - 1 - index).padStart(2, "0")}`,
          workspaceId,
        })),
        ...["Secret 1", "Secret 2"].map((name) => ({
          name,
          workspaceId,
          visibility: "restricted" as const,
          ownerId: owner.id,
        })),
      ],
    });
    await prisma.surveyEmbeddedData.createMany({
      data: surveys.map(({ id }) => ({
        workspaceId,
        surveyId: id,
        embeddedDataId: used.id,
        storageKey: "used",
        order: 0,
      })),
    });

    const fields = await getSharedEmbeddedDataWithUsage(
      workspaceId,
      buildVisibleSurveyWhere({
        enforced: true,
        isOrganizationAdmin: false,
        kind: "user",
        userId: reader.id,
      })
    );

    const [unusedField, usedField] = fields;
    expect(unusedField).toMatchObject({ key: "unused", surveyCount: 0, surveys: [], hiddenSurveyCount: 0 });
    expect(usedField).toMatchObject({ key: "used", surveyCount: visible + 2, hiddenSurveyCount: 2 });
    expect(usedField.surveys.map(({ name }) => name)).toEqual(
      Array.from(
        { length: EMBEDDED_DATA_LIST_MAX_NAMED_SURVEYS },
        (_, index) => `Open ${String(index).padStart(2, "0")}`
      )
    );
  });

  test("leaves out other workspaces' fields and surveys' own", async () => {
    await createSharedEmbeddedData(ids.workspaceId, field("ours"));
    await createSharedEmbeddedData(ids.otherWorkspaceId, field("theirs"));
    const survey = await prisma.survey.create({ data: { name: "S", workspaceId: ids.workspaceId } });
    await prisma.embeddedData.create({
      data: { name: "Own", source: "ingested", workspaceId: ids.workspaceId, surveyId: survey.id },
    });

    const fields = await getSharedEmbeddedDataWithUsage(ids.workspaceId, {});

    expect(fields.map(({ key }) => key)).toEqual(["ours"]);
  });

  test("costs the same statements for 2 fields and for 30", async () => {
    const seedLinked = async (workspaceId: string, count: number, surveyCount: number) => {
      const surveys = await prisma.survey.createManyAndReturn({
        data: Array.from({ length: surveyCount }, (_, index) => ({ name: `S${String(index)}`, workspaceId })),
      });
      const fields = await prisma.embeddedData.createManyAndReturn({
        data: Array.from({ length: count }, (_, index) => ({ ...field(`f_${String(index)}`), workspaceId })),
      });
      await prisma.surveyEmbeddedData.createMany({
        data: surveys.flatMap(({ id: surveyId }) =>
          fields.map(({ id, key }, order) => ({
            workspaceId,
            surveyId,
            embeddedDataId: id,
            storageKey: key ?? id,
            order,
          }))
        ),
      });
    };
    await seedLinked(ids.workspaceId, 2, 2);
    await seedLinked(ids.otherWorkspaceId, 30, 40);

    const few = await countQueries(() => getSharedEmbeddedDataWithUsage(ids.workspaceId, {}));
    const many = await countQueries(() => getSharedEmbeddedDataWithUsage(ids.otherWorkspaceId, {}));

    expect(few.result).toHaveLength(2);
    expect(many.result).toHaveLength(30);
    expect(many.result.every(({ surveys, surveyCount }) => surveys.length === 20 && surveyCount === 40)).toBe(
      true
    );
    expectFlatQueryCount("library list with usage", ["2 fields", few], ["30 fields", many]);
    // A parameter per linked survey would pass PostgreSQL's limit in a large workspace.
    expect(Math.max(...many.statements.map((sql) => sql.match(/\$\d+/g)?.length ?? 0))).toBeLessThan(20);
  });
});
