import { client, drain, kitRelations, queued, seed } from "./__mocks__/authorization-integration-setup";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { AuthorizationError } from "@formbricks/types/errors";
import { runAuthzedBackfill } from "@/lib/authzed/backfill";
import { createAuthzedBackfillApply, createAuthzedBackfillNoopApply } from "@/lib/authzed/backfill-apply";
import { AUTHZED_MAX_PRUNED_RESOURCES_PER_RUN } from "@/lib/authzed/constants";
import { getSurvey, updateSurveyInternal } from "@/lib/survey/service";
import { assertCanUseBrandKit } from "./authorization";

describe("brand kits checked in SpiceDB (ADR-0068)", () => {
  test("deleting a kit queues no revocation and removes its edges", async () => {
    const s = await seed();
    await prisma.brandKitWorkspace.create({ data: { brandKitId: s.everywhere, workspaceId: s.main.id } });
    await drain();

    await prisma.brandKit.delete({ where: { id: s.everywhere } });
    expect((await queued()).filter((entry) => entry.endsWith("revocation"))).toEqual([]);
    await drain();
    expect(await kitRelations(s.everywhere)).toEqual([]);
  });

  // The SpiceDB check runs before the write; a narrowing that commits before the write's transaction is
  // refused by the database check inside it, even while the graph still has the old edge.
  test("a survey save re-checks the kit's availability inside its transaction", async () => {
    const s = await seed();
    const created = await prisma.survey.create({
      data: { name: "Kit survey", workspaceId: s.main.id },
      select: { id: true },
    });
    const survey = await getSurvey(created.id);
    if (!survey) throw new Error("survey not found");
    // Narrowed away from Main in the database; the outbox is not drained, so SpiceDB still allows it.
    await prisma.brandKit.update({
      where: { id: s.everywhere },
      data: { availability: "workspaces", workspaces: { create: { workspaceId: s.other.id } } },
    });
    await expect(
      assertCanUseBrandKit({ actor: s.writeMember, brandKitId: s.everywhere, workspaceId: s.main.id })
    ).resolves.toBeUndefined();

    await expect(
      updateSurveyInternal({ ...survey, brandKitId: s.everywhere }, true, { actor: s.writeMember })
    ).rejects.toThrow(AuthorizationError);
    expect(
      (await prisma.survey.findUniqueOrThrow({ where: { id: created.id }, select: { brandKitId: true } }))
        .brandKitId
    ).toBe(s.mainKit);
  });

  test("a save refused for its kit leaves the survey's targeting as it was", async () => {
    const s = await seed();
    const segment = await prisma.segment.create({
      data: { filters: [], isPrivate: true, title: "private", workspaceId: s.main.id },
      select: { id: true },
    });
    const created = await prisma.survey.create({
      data: { name: "Kit survey", segmentId: segment.id, type: "link", workspaceId: s.main.id },
      select: { id: true },
    });
    const survey = await getSurvey(created.id);
    if (!survey) throw new Error("survey not found");
    // Narrowed away from Main in the database; SpiceDB still allows it (the outbox is not drained).
    await prisma.brandKit.update({
      where: { id: s.everywhere },
      data: { availability: "workspaces", workspaces: { create: { workspaceId: s.other.id } } },
    });

    // A link survey's save unlinks and deletes its private segment, unless the save is refused first.
    await expect(
      updateSurveyInternal({ ...survey, brandKitId: s.everywhere }, true, { actor: s.writeMember })
    ).rejects.toThrow(AuthorizationError);
    expect(
      await prisma.survey.findUniqueOrThrow({ where: { id: created.id }, select: { segmentId: true } })
    ).toEqual({ segmentId: segment.id });
    expect(await prisma.segment.count({ where: { id: segment.id } })).toBe(1);
  });

  test("a survey can't be saved with a kit that isn't available in its workspace", async () => {
    const s = await seed();
    const created = await prisma.survey.create({
      data: { name: "Kit survey", workspaceId: s.main.id },
      select: { brandKitId: true, id: true },
    });
    // The survey took its workspace's default kit.
    expect(created.brandKitId).toBe(s.mainKit);
    const survey = await getSurvey(created.id);
    if (!survey) throw new Error("survey not found");

    await expect(
      updateSurveyInternal({ ...survey, brandKitId: s.otherKit }, true, { actor: s.writeMember })
    ).rejects.toThrow(AuthorizationError);
    await expect(
      updateSurveyInternal({ ...survey, brandKitId: s.everywhere }, true, { actor: s.reader })
    ).rejects.toThrow(AuthorizationError);
    // No actor, no kit change.
    await expect(updateSurveyInternal({ ...survey, brandKitId: s.everywhere }, true)).rejects.toThrow(
      AuthorizationError
    );
    expect(
      (await prisma.survey.findUniqueOrThrow({ where: { id: created.id }, select: { brandKitId: true } }))
        .brandKitId
    ).toBe(s.mainKit);

    const saved = await updateSurveyInternal({ ...survey, brandKitId: s.everywhere }, true, {
      actor: s.writeMember,
    });
    expect(saved.brandKitId).toBe(s.everywhere);
    // A save that keeps the kit is not checked: the kit may since have stopped being offered.
    await expect(updateSurveyInternal({ ...saved, name: "Renamed" }, true)).resolves.toMatchObject({
      brandKitId: s.everywhere,
      name: "Renamed",
    });
  });

  test("the backfill projects every kit into an emptied graph, and reconciliation then finds no drift", async () => {
    const s = await seed();
    const kits = await prisma.brandKit.findMany({ select: { id: true } });
    expect(kits).toHaveLength(3);
    for (const { id } of kits) {
      await client().deleteRelationships({ resourceId: id, resourceType: "brand_kit" });
    }

    const request = {
      maxPrune: AUTHZED_MAX_PRUNED_RESOURCES_PER_RUN,
      prune: false,
      scope: { kind: "all" },
    } as const;
    const drift = await runAuthzedBackfill(
      { ...request, mode: "dry_run" },
      { apply: createAuthzedBackfillNoopApply(), client: client() }
    );
    expect(drift.status).toBe("drifted");
    expect(drift.counters.missing).toBe(kits.length);

    await runAuthzedBackfill(
      { ...request, mode: "apply" },
      { apply: createAuthzedBackfillApply(), client: client() }
    );
    const audit = await runAuthzedBackfill(
      { ...request, mode: "dry_run" },
      { apply: createAuthzedBackfillNoopApply(), client: client() }
    );
    expect(audit.status).toBe("reconciled");
    await expect(
      assertCanUseBrandKit({ actor: s.writeMember, brandKitId: s.everywhere, workspaceId: s.main.id })
    ).resolves.toBeUndefined();
  });

  test("the backfill reports a kit that drifted to the wrong availability, and repairs it", async () => {
    const s = await seed();
    // A forged selected-workspace edge on a kit available in all workspaces.
    await client().writeRelationships([
      {
        operation: "touch",
        relationship: {
          relation: "workspace",
          resource: { objectId: s.everywhere, objectType: "brand_kit" },
          subject: { objectId: s.other.id, objectType: "workspace" },
        },
      },
    ]);
    const request = {
      maxPrune: AUTHZED_MAX_PRUNED_RESOURCES_PER_RUN,
      prune: false,
      scope: { kind: "organization", organizationId: s.organizationId },
    } as const;
    const drift = await runAuthzedBackfill(
      { ...request, mode: "dry_run" },
      { apply: createAuthzedBackfillNoopApply(), client: client() }
    );
    expect(drift.mismatchedPermissions).toContainEqual(
      expect.objectContaining({ source: { brandKitId: s.everywhere, kind: "brandKit" } })
    );

    await runAuthzedBackfill(
      { ...request, mode: "apply" },
      { apply: createAuthzedBackfillApply(), client: client() }
    );
    expect(await kitRelations(s.everywhere)).toEqual([
      `all_workspaces@brand_kit:${s.everywhere}`,
      `organization@organization:${s.organizationId}`,
    ]);
  });
});
