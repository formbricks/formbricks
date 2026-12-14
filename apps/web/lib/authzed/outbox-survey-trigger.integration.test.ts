import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { clearOutbox, outboxRows, seedOrganization, seedUser } from "./outbox-test-fixtures";

beforeEach(async () => {
  await resetDb();
});

const seedSurvey = async (label: string) => {
  const [owner, organization] = await Promise.all([
    seedUser(`${label}@integration.test`),
    seedOrganization(label),
  ]);
  const workspace = await prisma.workspace.create({
    data: { name: `${label} Workspace`, organizationId: organization.id },
  });
  return { owner, organization, workspace };
};

const surveyEvents = async () => (await outboxRows()).filter((row) => row.targetType === "survey");

describe("AuthZed projection outbox triggers: survey (ENG-3282)", () => {
  test("classifies each survey transition by whether it can take access away", async () => {
    const { owner, organization, workspace } = await seedSurvey("survey-transitions");
    const other = await seedUser("survey-transitions-other@integration.test");
    const otherWorkspace = await prisma.workspace.create({
      data: { name: "Other Workspace", organizationId: organization.id },
    });
    await clearOutbox();

    // INSERT → grant. Also proves the `visibilityPending` trigger, not Prisma, decides the column: the
    // row starts in its initial projection (version 0, never acknowledged) until the projector runs.
    const survey = await prisma.survey.create({
      data: { name: "Transitions", workspaceId: workspace.id, ownerId: owner.id, createdBy: owner.id },
    });
    expect(survey).toMatchObject({
      visibilityPending: true,
      visibilityProjectedVersion: -1,
      visibilityVersion: 0,
    });
    expect(await surveyEvents()).toEqual([
      { isRevocation: false, primaryId: survey.id, secondaryId: null, targetType: "survey" },
    ]);

    const expectNext = async (
      data: Parameters<typeof prisma.survey.update>[0]["data"],
      isRevocation: boolean
    ) => {
      await clearOutbox();
      await prisma.survey.update({ where: { id: survey.id }, data });
      expect(await surveyEvents()).toEqual([
        { isRevocation, primaryId: survey.id, secondaryId: null, targetType: "survey" },
      ]);
    };

    await expectNext({ visibility: "restricted" }, true); // workspace → restricted drops the shared edge
    await expectNext({ visibility: "workspace" }, false); // restricted → workspace only adds
    await expectNext({ visibility: "workspace" }, false); // unchanged facts project identical edges
    await expectNext({ ownerId: other.id }, true); // the previous owner loses change_visibility
    await expectNext({ workspaceId: otherWorkspace.id }, true); // the previous workspace loses read

    // Content writes are not authorization facts: the trigger does not fire at all.
    await clearOutbox();
    await prisma.survey.update({ where: { id: survey.id }, data: { blocks: [], name: "Renamed" } });
    await prisma.survey.update({ where: { id: survey.id }, data: { visibilityVersion: { increment: 1 } } });
    expect(await surveyEvents()).toEqual([]);

    // DELETE is not a revocation: every survey decision resolves the row first and denies once it is
    // gone, and counting it would let a workspace delete with many surveys arm the freshness guard.
    await clearOutbox();
    await prisma.survey.delete({ where: { id: survey.id } });
    expect(await surveyEvents()).toEqual([
      { isRevocation: false, primaryId: survey.id, secondaryId: null, targetType: "survey" },
    ]);
  });

  test("keeps visibilityPending in step with the two versions", async () => {
    const { workspace } = await seedSurvey("survey-pending");
    // Whatever pair the insert supplies, it starts in its initial projection.
    const survey = await prisma.survey.create({
      data: {
        name: "Pending",
        visibilityProjectedVersion: 3,
        visibilityVersion: 3,
        workspaceId: workspace.id,
      },
    });
    expect(survey).toMatchObject({
      visibilityPending: true,
      visibilityProjectedVersion: -1,
      visibilityVersion: 0,
    });

    const acked = await prisma.survey.update({
      where: { id: survey.id },
      data: { visibilityProjectedVersion: survey.visibilityVersion },
    });
    expect(acked.visibilityPending).toBe(false);

    // Only an insert is rewritten: an update that leaves the versions equal stays settled.
    const touched = await prisma.survey.update({
      where: { id: survey.id },
      data: { visibilityPending: true },
    });
    expect(touched).toMatchObject({ visibilityPending: false, visibilityVersion: 0 });

    const bumped = await prisma.survey.update({
      where: { id: survey.id },
      data: { visibilityVersion: { increment: 1 } },
    });
    expect(bumped.visibilityPending).toBe(true);
  });

  test("sets the owner to null when the owning user is deleted, without a survey revocation", async () => {
    const { owner, workspace } = await seedSurvey("survey-owner-delete");
    const surveys = await Promise.all(
      ["Orphan 1", "Orphan 2", "Orphan 3"].map((name) =>
        prisma.survey.create({ data: { name, workspaceId: workspace.id, ownerId: owner.id } })
      )
    );
    const restricted = await prisma.survey.create({
      data: {
        name: "Orphan restricted",
        workspaceId: workspace.id,
        ownerId: owner.id,
        visibility: "restricted",
      },
    });
    await clearOutbox();

    await prisma.user.delete({ where: { id: owner.id } });

    for (const survey of [...surveys, restricted]) {
      await expect(
        prisma.survey.findUniqueOrThrow({ where: { id: survey.id }, select: { ownerId: true } })
      ).resolves.toEqual({ ownerId: null });
    }
    // One reconcile per survey, none of them a revocation: both owner arms intersect workspace read,
    // which the user's own revocation (below) already takes away.
    const events = await surveyEvents();
    expect(events).toHaveLength(4);
    expect(events.every((event) => !event.isRevocation)).toBe(true);
    expect((await outboxRows()).some((row) => row.targetType === "user" && row.isRevocation)).toBe(true);
  });

  test("still counts an owner cleared together with a revoking change as a revocation", async () => {
    const { owner, workspace } = await seedSurvey("survey-owner-null-restrict");
    const survey = await prisma.survey.create({
      data: { name: "Restrict", workspaceId: workspace.id, ownerId: owner.id },
    });
    const otherWorkspace = await prisma.workspace.create({
      data: { name: "Moved", organizationId: workspace.organizationId },
    });

    await clearOutbox();
    await prisma.survey.update({
      where: { id: survey.id },
      data: { ownerId: null, visibility: "restricted" },
    });
    expect(await surveyEvents()).toEqual([
      { isRevocation: true, primaryId: survey.id, secondaryId: null, targetType: "survey" },
    ]);

    await clearOutbox();
    await prisma.survey.update({ where: { id: survey.id }, data: { visibility: "workspace" } });
    await prisma.survey.update({ where: { id: survey.id }, data: { ownerId: owner.id } });
    await clearOutbox();
    await prisma.survey.update({
      where: { id: survey.id },
      data: { ownerId: null, workspaceId: otherWorkspace.id },
    });
    expect(await surveyEvents()).toEqual([
      { isRevocation: true, primaryId: survey.id, secondaryId: null, targetType: "survey" },
    ]);
  });
});
