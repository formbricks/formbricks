import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { OperationNotAllowedError } from "@formbricks/types/errors";
import { resetDb } from "@/integration/reset-db";
import { SurveyPurgingError } from "@/modules/survey/archive/lib/survey-purging-error";
import { restoreSurvey } from "@/modules/survey/lib/surveys";

/**
 * Restoring a survey the archive purge has started on, against a real database: the purge deletes in
 * batches, so such a survey has already lost part of its data and must stay archived.
 */
describe("restoring a survey that is being purged (real Postgres)", () => {
  let workspaceId: string;

  beforeEach(async () => {
    await resetDb();
    const organizationId = (await prisma.organization.create({ data: { name: "Acme" } })).id;
    workspaceId = (await prisma.workspace.create({ data: { name: "Europe", organizationId } })).id;
  });

  test("restores an archived survey the purge hasn't started on", async () => {
    const { id } = await prisma.survey.create({
      data: { name: "Old feedback", workspaceId, status: "paused", archivedAt: new Date() },
    });

    await expect(restoreSurvey(id)).resolves.toMatchObject({ archivedAt: null, changed: true });
    expect(await prisma.survey.findUniqueOrThrow({ where: { id }, select: { archivedAt: true } })).toEqual({
      archivedAt: null,
    });
  });

  test("refuses a survey with purgingAt set and leaves the row as it was", async () => {
    const archivedAt = new Date("2030-01-01T00:00:00.000Z");
    const purgingAt = new Date("2030-02-01T00:00:00.000Z");
    const { id, updatedAt } = await prisma.survey.create({
      data: { name: "Old feedback", workspaceId, status: "paused", archivedAt, purgingAt },
    });

    const restore = restoreSurvey(id);
    await expect(restore).rejects.toThrow(SurveyPurgingError);
    await expect(restore).rejects.toThrow(OperationNotAllowedError);

    expect(
      await prisma.survey.findUniqueOrThrow({
        where: { id },
        select: { archivedAt: true, purgingAt: true, updatedAt: true },
      })
    ).toEqual({ archivedAt, purgingAt, updatedAt });
    expect(await prisma.retentionSurveyRestore.count()).toBe(0);
  });
});
