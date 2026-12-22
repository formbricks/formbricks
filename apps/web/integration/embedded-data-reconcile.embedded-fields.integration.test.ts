import { readFields, seedSurvey } from "./__mocks__/embedded-data-reconcile-integration-setup";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { type TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import { reconcileEmbeddedData } from "@/lib/embedded-data/reconcile";

/**
 * ENG-3228: the V2 carrier, against real Postgres.
 *
 * What only a database can show here is the shared library: a link that points at a
 * workspace-owned row rather than one this survey owns, the composite foreign key behind it, and the
 * refusals for a link the workspace cannot honour. The unit plan tests reason about ownership, but
 * nothing there can tell a real row from a fabricated id.
 */
describe("reconcileEmbeddedData with embeddedFields (real Postgres)", () => {
  const localEntry = (
    storageKey: string,
    overrides: Partial<TLinkedEmbeddedField["field"]> = {}
  ): TLinkedEmbeddedField => ({
    field: {
      key: null,
      name: storageKey,
      source: "ingested",
      dataType: "string",
      defaultValue: null,
      locked: false,
      ...overrides,
    },
    link: { storageKey },
  });

  /** A workspace library field, plus the entry a survey sends to link it. */
  const seedSharedField = async (
    workspaceId: string,
    overrides: { key?: string; name?: string; source?: "computed" | "ingested" } = {}
  ) => {
    const key = overrides.key ?? "plan_tier";
    const row = await prisma.embeddedData.create({
      data: {
        workspaceId,
        key,
        name: overrides.name ?? "Plan tier",
        source: overrides.source ?? "ingested",
      },
    });

    return {
      row,
      entry: {
        field: {
          id: row.id,
          key: row.key,
          name: row.name,
          source: row.source,
          dataType: row.dataType,
          defaultValue: row.defaultValue,
          locked: row.locked,
        },
        // Shared ingested fields are addressed by the library key in every survey that links them.
        link: { storageKey: key },
      } satisfies TLinkedEmbeddedField,
    };
  };

  const reconcileFields = (surveyId: string, workspaceId: string, embeddedFields: TLinkedEmbeddedField[]) =>
    prisma.$transaction((tx) =>
      reconcileEmbeddedData(tx, { surveyId, workspaceId, patch: { embeddedFields } })
    );

  test("writes the type, default and lock the legacy columns have no carrier for", async () => {
    const { surveyId, workspaceId } = await seedSurvey();

    await reconcileFields(surveyId, workspaceId, [
      localEntry("seats", { dataType: "number", defaultValue: 5, locked: true }),
    ]);

    expect(await readFields(surveyId)).toEqual([
      {
        storageKey: "seats",
        name: "seats",
        source: "ingested",
        dataType: "number",
        defaultValue: 5,
        key: null,
        surveyId,
      },
    ]);
    expect(await prisma.embeddedData.findFirstOrThrow({ where: { surveyId } })).toMatchObject({
      locked: true,
    });
  });

  test("links a library row instead of creating a private copy of it", async () => {
    const { surveyId, workspaceId } = await seedSurvey();
    const { row, entry } = await seedSharedField(workspaceId);

    await reconcileFields(surveyId, workspaceId, [entry]);

    // One row in the workspace — the library's — and a link from this survey to it.
    expect(await prisma.embeddedData.count({ where: { workspaceId } })).toBe(1);
    expect(await prisma.surveyEmbeddedData.findFirstOrThrow({ where: { surveyId } })).toMatchObject({
      embeddedDataId: row.id,
      storageKey: "plan_tier",
    });
  });

  test("never writes a shared definition, whatever the payload claims about it", async () => {
    const { surveyId, workspaceId } = await seedSurvey();
    const { row, entry } = await seedSharedField(workspaceId);

    await reconcileFields(surveyId, workspaceId, [
      { ...entry, field: { ...entry.field, name: "Hijacked", dataType: "number", locked: true } },
    ]);

    expect(await prisma.embeddedData.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
      name: "Plan tier",
      dataType: "string",
      locked: false,
    });
  });

  test("clone-to-edit swaps the link for a row the survey owns, under the same storage key", async () => {
    const { surveyId, workspaceId } = await seedSurvey();
    const { row, entry } = await seedSharedField(workspaceId);
    await reconcileFields(surveyId, workspaceId, [entry]);

    await reconcileFields(surveyId, workspaceId, [localEntry("plan_tier", { name: "plan_tier" })]);

    // The library row survives untouched; the survey now owns a definition at the same address, so
    // responses keyed by `plan_tier` keep resolving.
    expect(await prisma.embeddedData.findUnique({ where: { id: row.id } })).not.toBeNull();
    expect(await readFields(surveyId)).toEqual([
      expect.objectContaining({ storageKey: "plan_tier", key: null, surveyId }),
    ]);
  });

  test("replacing a local field with the library one deletes the row this survey owned", async () => {
    const { surveyId, workspaceId } = await seedSurvey();
    await reconcileFields(surveyId, workspaceId, [localEntry("plan_tier")]);
    const owned = await prisma.embeddedData.findFirstOrThrow({ where: { surveyId } });
    const { row, entry } = await seedSharedField(workspaceId);

    await reconcileFields(surveyId, workspaceId, [entry]);

    expect(await prisma.embeddedData.findUnique({ where: { id: owned.id } })).toBeNull();
    expect(await prisma.surveyEmbeddedData.findFirstOrThrow({ where: { surveyId } })).toMatchObject({
      embeddedDataId: row.id,
    });
  });

  describe("a link the workspace cannot honour is refused before anything is written", () => {
    test("a stale id — the library row was deleted", async () => {
      const { surveyId, workspaceId } = await seedSurvey();
      const { row, entry } = await seedSharedField(workspaceId);
      await prisma.embeddedData.delete({ where: { id: row.id } });

      await expect(reconcileFields(surveyId, workspaceId, [entry])).rejects.toThrow(/plan_tier/);
      expect(await prisma.surveyEmbeddedData.count({ where: { surveyId } })).toBe(0);
    });

    test("an id that names a local row, which belongs to one survey and is not the library's", async () => {
      const { surveyId, workspaceId } = await seedSurvey();
      await reconcileFields(surveyId, workspaceId, [localEntry("plan")]);
      const local = await prisma.embeddedData.findFirstOrThrow({ where: { surveyId } });
      const other = await prisma.survey.create({ data: { name: "Other", workspaceId } });

      await expect(
        reconcileFields(other.id, workspaceId, [
          { field: { ...localEntry("plan").field, id: local.id, key: "plan" }, link: { storageKey: "plan" } },
        ])
      ).rejects.toThrow(/plan/);
    });

    test("a library row of the other source", async () => {
      const { surveyId, workspaceId } = await seedSurvey();
      const { entry } = await seedSharedField(workspaceId, { key: "score", source: "computed" });

      await expect(
        reconcileFields(surveyId, workspaceId, [{ ...entry, field: { ...entry.field, source: "ingested" } }])
      ).rejects.toThrow(/score/);
    });

    test("a library row from another workspace", async () => {
      const { surveyId, workspaceId } = await seedSurvey();
      const { workspaceId: otherWorkspaceId } = await seedSurvey();
      const { entry } = await seedSharedField(otherWorkspaceId);

      await expect(reconcileFields(surveyId, workspaceId, [entry])).rejects.toThrow(/plan_tier/);
      expect(await prisma.surveyEmbeddedData.count({ where: { surveyId } })).toBe(0);
    });

    test("a shared entry that names no row at all", async () => {
      const { surveyId, workspaceId } = await seedSurvey();

      await expect(
        reconcileFields(surveyId, workspaceId, [localEntry("plan_tier", { key: "plan_tier" })])
      ).rejects.toThrow(/plan_tier/);
    });
  });
});
