import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { type TApiOwner, createOwnerApiKey, seedOwner } from "@/integration/api-routes";
import { type TDistributionAction, distributionsApi } from "@/integration/distributions-api";
import { startWhileLocked } from "@/integration/postgres-locks";
import { resetDb } from "@/integration/reset-db";
import { deleteDistribution } from "@/modules/distributions/lib/service";
import { getIsSpamProtectionEnabled } from "@/modules/ee/license-check/lib/utils";

/**
 * The Distributions API against real Postgres and SpiceDB, through its route handlers (spec "Testing
 * Decisions", seam 3): the status moves, updates and their Survey link rules, the delete rules, and the
 * numbers. Listing, creating and access are in `distributions.integration.test.ts`.
 */

vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);

// The harness has no licence and no reCAPTCHA keys: spam protection is granted per test.
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsSpamProtectionEnabled: vi.fn().mockResolvedValue(false),
}));

let owner: TApiOwner;
let apiKey: string;

const { seedSurvey, surveyLinkOf, list, read, patch, remove, act, createLink, seedInvite } = distributionsApi(
  () => apiKey
);

beforeEach(async () => {
  await resetDb();
  vi.mocked(getIsSpamProtectionEnabled).mockResolvedValue(false);
  owner = await seedOwner();
  apiKey = await createOwnerApiKey(owner);
});

describe("status moves", () => {
  test("draft → active → paused → active → archived → paused", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId);

    const steps: [TDistributionAction, string][] = [
      ["publish", "active"],
      ["pause", "paused"],
      ["resume", "active"],
      ["archive", "archived"],
      ["unarchive", "paused"],
    ];
    for (const [action, status] of steps) {
      const moved = await act(action, surveyId, link.id);
      expect(moved.status, `${action}: ${JSON.stringify(moved.body)}`).toBe(200);
      expect(moved.body.data.status).toBe(status);
    }
  });

  test("a move the status doesn't allow is a 409 that names the status and the move", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId);

    const refused = await act("pause", surveyId, link.id);

    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      code: "invalid_distribution_state",
      details: { status: "draft", action: "pause" },
    });
    expect((await act("archive", surveyId, link.id)).body.code).toBe("invalid_distribution_state");
  });

  test("repeating a move answers 200 and changes nothing", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId);
    await act("publish", surveyId, link.id);
    const before = await prisma.distribution.findUniqueOrThrow({ where: { id: link.id } });

    const again = await act("publish", surveyId, link.id);

    expect(again.status).toBe(200);
    expect(again.body.data.status).toBe("active");
    const after = await prisma.distribution.findUniqueOrThrow({ where: { id: link.id } });
    expect(after.updatedAt).toEqual(before.updatedAt);
  });

  test("a move is decided on the status another move has just left", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId);
    await act("publish", surveyId, link.id);

    const paused = await startWhileLocked(
      (tx) => tx.distribution.update({ where: { id: link.id }, data: { status: "archived" } }),
      () => act("pause", surveyId, link.id)
    );

    expect(paused.status, JSON.stringify(paused.body)).toBe(409);
    expect(paused.body).toMatchObject({
      code: "invalid_distribution_state",
      details: { status: "archived", action: "pause" },
    });
    expect((await prisma.distribution.findUniqueOrThrow({ where: { id: link.id } })).status).toBe("archived");
  });

  test("the Survey link can be paused and resumed but never archived", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const { id } = await surveyLinkOf(surveyId);

    expect((await act("pause", surveyId, id)).body.data.status).toBe("paused");
    const archived = await act("archive", surveyId, id);
    expect(archived.status).toBe(409);
    expect(archived.body.code).toBe("survey_link_not_removable");
    expect((await act("resume", surveyId, id)).body.data.status).toBe("active");
  });
});

describe("update", () => {
  test("renames any distribution, the Survey link included", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const { id } = await surveyLinkOf(surveyId);

    const renamed = await patch(surveyId, id, { name: "Website footer" });

    expect(renamed.status, JSON.stringify(renamed.body)).toBe(200);
    expect(renamed.body.data).toMatchObject({ name: "Website footer", isSurveyLink: true });
  });

  test("the Survey link's settings are written back to its survey", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const { id } = await surveyLinkOf(surveyId);

    const changed = await patch(surveyId, id, { pin: "1234", access: "invite_only" });

    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(changed.body.data).toMatchObject({ hasPin: true, access: "invite_only" });
    const survey = await prisma.survey.findUniqueOrThrow({
      where: { id: surveyId },
      select: { pin: true, singleUse: true },
    });
    expect(survey.pin).toBe("1234");
    expect(survey.singleUse).toMatchObject({ enabled: true });
  });

  test("clears a PIN with null and leaves fields it isn't sent alone", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId, { pin: "4821", isVerifyEmailEnabled: true });

    const cleared = await patch(surveyId, link.id, { pin: null });

    expect(cleared.body.data).toMatchObject({
      hasPin: false,
      isVerifyEmailEnabled: true,
      name: "Newsletter",
    });
  });

  test("a blank name is a 422", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId);
    expect((await patch(surveyId, link.id, { name: "   " })).status).toBe(422);
  });

  test("with expectedUpdatedAt, a change made since the read is a 409 that writes nothing", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId);
    const readAt = link.updatedAt;

    const first = await patch(surveyId, link.id, { name: "Spring mailing", expectedUpdatedAt: readAt });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const currentUpdatedAt = (first.body.data as { updatedAt: string }).updatedAt;
    expect(currentUpdatedAt).not.toBe(readAt);

    // A second editor still holding the first read.
    const stale = await patch(surveyId, link.id, { pin: "4821", expectedUpdatedAt: readAt });

    expect(stale.status).toBe(409);
    expect(stale.body).toMatchObject({
      code: "conflict",
      details: { expectedUpdatedAt: readAt, currentUpdatedAt },
    });
    expect((await read(surveyId, link.id)).body.data).toMatchObject({
      name: "Spring mailing",
      hasPin: false,
    });
  });
});

describe("delete", () => {
  test("deletes a distribution without responses, with its invites, and keeps its displays", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId);
    await act("publish", surveyId, link.id);
    await seedInvite(surveyId, link.id, owner.workspaceId, 1);
    await seedInvite(surveyId, link.id, owner.workspaceId, 2);
    const display = await prisma.display.create({ data: { surveyId, distributionId: link.id } });

    const deleted = await remove(surveyId, link.id);

    expect(deleted.status).toBe(204);
    expect(await prisma.distribution.count({ where: { id: link.id } })).toBe(0);
    expect(await prisma.surveyInvite.count({ where: { surveyId } })).toBe(0);
    expect(
      await prisma.display.findUniqueOrThrow({ where: { id: display.id }, select: { distributionId: true } })
    ).toEqual({ distributionId: null });
  });

  test("refuses a distribution with responses", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId);
    await prisma.response.create({ data: { surveyId, distributionId: link.id } });

    const refused = await remove(surveyId, link.id);

    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("distribution_has_responses");
    expect(await prisma.distribution.count({ where: { id: link.id } })).toBe(1);
  });

  test("counts an invite made while it was being deleted, for the audit event", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const link = await createLink(surveyId);

    const deleted = await startWhileLocked(
      (tx) =>
        tx.surveyInvite.create({
          data: {
            surveyId,
            workspaceId: owner.workspaceId,
            distributionId: link.id,
            tokenHash: "hash-late",
            tokenEncrypted: "encrypted",
            source: "api",
          },
          select: { id: true },
        }),
      () => deleteDistribution({ surveyId, distributionId: link.id })
    );

    expect(deleted).toMatchObject({ ok: true, deleted: { id: link.id, invites: 1 } });
    expect(await prisma.surveyInvite.count({ where: { surveyId } })).toBe(0);
  });

  test("never deletes the Survey link", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const { id } = await surveyLinkOf(surveyId);

    const refused = await remove(surveyId, id);

    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe("survey_link_not_removable");
    expect(await prisma.distribution.count({ where: { id } })).toBe(1);
  });
});

describe("numbers", () => {
  test("count opens, responses, completion and invites per distribution; unattributed rows are the Survey link's", async () => {
    const surveyId = await seedSurvey(owner.workspaceId);
    const surveyLink = await surveyLinkOf(surveyId);
    const link = await createLink(surveyId);

    await prisma.display.createMany({
      data: [
        { surveyId, distributionId: link.id },
        { surveyId, distributionId: link.id },
        { surveyId, distributionId: link.id },
        { surveyId, distributionId: surveyLink.id },
        { surveyId, distributionId: null },
      ],
    });
    await prisma.response.createMany({
      data: [
        { surveyId, distributionId: link.id, finished: true },
        { surveyId, distributionId: link.id, finished: false },
        { surveyId, distributionId: null, finished: true },
      ],
    });
    await seedInvite(surveyId, link.id, owner.workspaceId, 1);
    await seedInvite(surveyId, link.id, owner.workspaceId, 2);
    await prisma.surveyInvite.create({
      data: {
        surveyId,
        workspaceId: owner.workspaceId,
        distributionId: null,
        tokenHash: "hash-unattributed",
        tokenEncrypted: "encrypted",
        source: "api",
      },
    });

    const listed = await list(surveyId);
    const byName = Object.fromEntries(
      (listed.body.data as { name: string; stats: unknown }[]).map((d) => [d.name, d.stats])
    );

    expect(byName["Newsletter"]).toEqual({
      opens: 3,
      responses: 2,
      completedResponses: 1,
      completionRate: 33.33,
      invites: 2,
    });
    expect(byName["Survey link"]).toEqual({
      opens: 2,
      responses: 1,
      completedResponses: 1,
      completionRate: 50,
      invites: 1,
    });
    expect((await read(surveyId, link.id)).body.data.stats).toEqual(byName["Newsletter"]);
  });
});
