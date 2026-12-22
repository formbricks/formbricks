import { BLOCKS, reconcile } from "./__mocks__/embedded-data-reconcile-integration-setup";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { type TSurvey } from "@formbricks/types/surveys/types";
import { reconcileEmbeddedData } from "@/lib/embedded-data/reconcile";
import { selectSurvey } from "@/lib/survey/service";
import { transformPrismaSurvey } from "@/lib/survey/utils";
import { copySurveyToOtherWorkspace } from "@/modules/survey/list/lib/survey";

/**
 * ENG-3228: what a duplicate does with the source survey's Embedded Data.
 *
 * `copySurveyToOtherWorkspace` used to read the source's legacy columns, which cannot say that a
 * field is a link to the workspace library — so every copy silently localized every shared field.
 * It now reads the rows and decides per field, and the three outcomes are only distinguishable
 * against a real database with two workspaces and two libraries in it.
 */
describe("copySurveyToOtherWorkspace carries Embedded Data ownership (real Postgres)", () => {
  const seedWorkspace = async (name: string) => {
    const organization = await prisma.organization.create({ data: { name: `${name} Org` } });
    const workspace = await prisma.workspace.create({
      data: { name, organizationId: organization.id },
    });
    return workspace.id;
  };

  const seedCopyFixture = async () => {
    const workspaceId = await seedWorkspace("Copy Source");
    const user = await prisma.user.create({
      data: { email: `copy-${workspaceId}@example.com`, name: "Copier", emailVerified: true },
    });
    const survey = await prisma.survey.create({
      data: { name: "Copy Source Survey", type: "link", workspaceId, blocks: BLOCKS as never },
    });
    return { workspaceId, surveyId: survey.id, userId: user.id };
  };

  /** The copy's fields, as the ownership question asks them: local, or a link to which row. */
  const readCopiedOwnership = async (surveyId: string) =>
    prisma.surveyEmbeddedData
      .findMany({
        where: { surveyId },
        orderBy: [{ order: "asc" }, { storageKey: "asc" }],
        select: {
          storageKey: true,
          embeddedData: { select: { id: true, key: true, name: true, surveyId: true } },
        },
      })
      .then((links) =>
        links.map(({ storageKey, embeddedData }) => ({
          storageKey,
          key: embeddedData.key,
          name: embeddedData.name,
          isLocalToTheCopy: embeddedData.surveyId === surveyId,
          fieldId: embeddedData.id,
        }))
      );

  test("re-links the same library row when the copy stays in the workspace", async () => {
    const { workspaceId, surveyId, userId } = await seedCopyFixture();
    const shared = await prisma.embeddedData.create({
      data: { workspaceId, key: "plan_tier", name: "Plan tier", source: "ingested" },
    });
    await prisma.$transaction((tx) =>
      reconcileEmbeddedData(tx, {
        surveyId,
        workspaceId,
        patch: {
          embeddedFields: [
            {
              field: {
                id: shared.id,
                key: "plan_tier",
                name: "Plan tier",
                source: "ingested",
                dataType: "string",
                defaultValue: null,
                locked: false,
              },
              link: { storageKey: "plan_tier" },
            },
          ],
        },
      })
    );

    const copy = await copySurveyToOtherWorkspace(workspaceId, surveyId, workspaceId, userId);

    expect(await readCopiedOwnership(copy.id)).toEqual([
      {
        storageKey: "plan_tier",
        key: "plan_tier",
        name: "Plan tier",
        isLocalToTheCopy: false,
        fieldId: shared.id,
      },
    ]);
    // Still one definition in the workspace: the two surveys share it, they do not each own one.
    expect(await prisma.embeddedData.count({ where: { workspaceId } })).toBe(1);
  });

  test("links the target workspace's field of the same key, and localizes when it has none", async () => {
    const { workspaceId, surveyId, userId } = await seedCopyFixture();
    const targetWorkspaceId = await seedWorkspace("Copy Target");
    const sourceLibrary = await Promise.all(
      (["plan_tier", "cohort"] as const).map((key) =>
        prisma.embeddedData.create({
          data: { workspaceId, key, name: `Source ${key}`, source: "ingested" },
        })
      )
    );
    // The target library holds one of the two, under the same key, source and type.
    const targetMatch = await prisma.embeddedData.create({
      data: {
        workspaceId: targetWorkspaceId,
        key: "plan_tier",
        name: "Target plan tier",
        source: "ingested",
      },
    });
    await prisma.$transaction((tx) =>
      reconcileEmbeddedData(tx, {
        surveyId,
        workspaceId,
        patch: {
          embeddedFields: sourceLibrary.map((row) => ({
            field: {
              id: row.id,
              key: row.key,
              name: row.name,
              source: row.source,
              dataType: row.dataType,
              defaultValue: row.defaultValue,
              locked: row.locked,
            },
            link: { storageKey: row.key as string },
          })),
        },
      })
    );

    const copy = await copySurveyToOtherWorkspace(workspaceId, surveyId, targetWorkspaceId, userId);

    expect(await readCopiedOwnership(copy.id)).toEqual([
      {
        storageKey: "plan_tier",
        key: "plan_tier",
        name: "Target plan tier",
        isLocalToTheCopy: false,
        fieldId: targetMatch.id,
      },
      // No `cohort` in the target library, so the copy keeps the field as its own rather than losing
      // it — named by the library key, which is what the derived legacy shape and recall address it by.
      {
        storageKey: "cohort",
        key: null,
        name: "cohort",
        isLocalToTheCopy: true,
        fieldId: expect.any(String),
      },
    ]);
    expect(await prisma.embeddedData.count({ where: { workspaceId } })).toBe(2);
  });

  test("a survey with only local fields copies exactly as it always did", async () => {
    const { workspaceId, surveyId, userId } = await seedCopyFixture();
    await reconcile(surveyId, workspaceId, {
      variables: [{ id: "clx000000000000000000001", name: "score", type: "number", value: 7 }],
      hiddenFields: { enabled: true, fieldIds: ["plan"] },
    });
    const targetWorkspaceId = await seedWorkspace("Copy Plain Target");

    const copy = await copySurveyToOtherWorkspace(workspaceId, surveyId, targetWorkspaceId, userId);

    expect(await readCopiedOwnership(copy.id)).toEqual([
      expect.objectContaining({ storageKey: "clx000000000000000000001", key: null, isLocalToTheCopy: true }),
      expect.objectContaining({ storageKey: "plan", key: null, isLocalToTheCopy: true }),
    ]);
    const readBack = transformPrismaSurvey<TSurvey>(
      await prisma.survey.findUniqueOrThrow({ where: { id: copy.id }, select: selectSurvey })
    );
    expect({ variables: readBack.variables, hiddenFields: readBack.hiddenFields }).toEqual({
      variables: [{ id: "clx000000000000000000001", name: "score", type: "number", value: 7 }],
      hiddenFields: { enabled: true, fieldIds: ["plan"] },
    });
  });
});
