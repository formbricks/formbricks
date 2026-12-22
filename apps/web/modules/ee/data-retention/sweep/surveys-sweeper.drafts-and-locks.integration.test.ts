import {
  CLOCK_MARGIN_MINUTES,
  PERIOD,
  WARN,
  ageNotice,
  ago,
  caps,
  notice,
  setSurveyTimes,
  sweep,
  travel,
} from "./__mocks__/surveys-sweeper-integration-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { type RetentionSurveyCondition } from "@formbricks/database/prisma";
import { resetDb } from "@/integration/reset-db";
import { sendSurveyRetentionNoticeEmail } from "@/modules/email";
import { restoreSurvey } from "@/modules/survey/lib/surveys";
import { getRetentionClockCutoffs } from "../lib/schedule";
import { openRetentionRun } from "./run";
import { archiveDueSurvey, createSurveysSweeper } from "./surveys-sweeper";
import { runDataRetentionSweep } from "./sweep";

describe("surveys sweeper (real Postgres)", () => {
  let organizationId: string;
  let workspaceId: string;
  let ownerId: string;

  const createSurvey = async (
    name: string,
    { age, status }: { age: number; status?: "inProgress" | "draft" }
  ) => {
    const id = (
      await prisma.survey.create({ data: { name, workspaceId, ownerId, status: status ?? "inProgress" } })
    ).id;
    await setSurveyTimes(id, { createdAt: ago(age), updatedAt: ago(age) });
    return id;
  };

  const enablePolicy = (conditions: RetentionSurveyCondition[]) =>
    prisma.retentionPolicy.create({
      data: {
        organizationId,
        entity: "surveys",
        enabled: true,
        enabledAt: ago(1000),
        warnDays: WARN,
        periodDays: PERIOD,
        conditions,
      },
    });

  /** What the runs did, skips aside: History's rows that changed something. */
  const actions = async () =>
    (
      await prisma.retentionRunItem.findMany({
        where: { action: { not: "skipped" } },
        orderBy: [{ run: { startedAt: "asc" } }, { id: "asc" }],
      })
    ).map((item) => [item.action, item.targetId]);

  const latestRun = () => prisma.retentionRun.findFirstOrThrow({ orderBy: { startedAt: "desc" } });

  const isArchived = async (surveyId: string) =>
    (await prisma.survey.findUniqueOrThrow({ where: { id: surveyId } })).archivedAt !== null;

  beforeEach(async () => {
    vi.clearAllMocks();
    caps.notices = 0;
    caps.actions = 0;
    await resetDb();
    vi.mocked(sendSurveyRetentionNoticeEmail).mockResolvedValue(true);
    organizationId = (await prisma.organization.create({ data: { name: "Acme" } })).id;
    workspaceId = (await prisma.workspace.create({ data: { name: "Europe", organizationId } })).id;
    ownerId = (await prisma.user.create({ data: { name: "Ada", email: "ada@example.com" } })).id;
    await prisma.membership.create({
      data: { userId: ownerId, organizationId, role: "member", accepted: true },
    });
  });

  // Decided 12 Oct (Tiago): a draft nobody has touched for the whole period is unused data like any other
  // survey, so the policy warns about it and archives it. Only a survey scheduled to launch is left alone.
  test("warns about and archives a draft untouched for the whole period", async () => {
    await enablePolicy(["noChange"]);
    const draft = await createSurvey("Forgotten draft", { age: 400, status: "draft" });

    await sweep();
    expect(await notice(draft)).not.toBeNull();
    expect(vi.mocked(sendSurveyRetentionNoticeEmail).mock.calls[0][0].archivedSurveys).toEqual([
      expect.objectContaining({ name: "Forgotten draft" }),
    ]);

    await ageNotice(draft, WARN + 1);
    await sweep();

    expect((await prisma.survey.findUniqueOrThrow({ where: { id: draft } })).archivedAt).toEqual(
      expect.any(Date)
    );
  });

  test("leaves a survey scheduled to launch later alone", async () => {
    await enablePolicy(["noChange"]);
    const scheduled = await createSurvey("Launches soon", { age: 400 });
    await prisma.$executeRaw`UPDATE "Survey" SET "publishOn" = ${ago(-10)} WHERE "id" = ${scheduled}`;

    await sweep();

    expect(sendSurveyRetentionNoticeEmail).not.toHaveBeenCalled();
  });

  test("skips a survey nobody eligible can be told about", async () => {
    await enablePolicy(["noChange"]);
    const survey = await createSurvey("Old feedback", { age: 400 });

    await runDataRetentionSweep({
      checkLicence: async () => true,
      sweepers: { surveys: createSurveysSweeper(async () => new Set()) },
    });

    expect(sendSurveyRetentionNoticeEmail).not.toHaveBeenCalled();
    expect(await notice(survey)).toBeNull();
    expect(await prisma.retentionRunItem.findMany()).toEqual([
      expect.objectContaining({ action: "skipped", skipReason: "noRecipient", targetId: survey }),
    ]);
  });

  test("leaves a survey archived by hand to the purge", async () => {
    await enablePolicy(["noChange"]);
    const survey = await createSurvey("Old feedback", { age: 400 });
    await prisma.$executeRaw`UPDATE "Survey" SET "archivedAt" = ${ago(5)} WHERE "id" = ${survey}`;

    await sweep();

    expect(sendSurveyRetentionNoticeEmail).not.toHaveBeenCalled();
    expect(await notice(survey)).toBeNull();
  });

  test("re-checks under the lock: an exemption or an edit after the run read the survey stops the archive", async () => {
    await enablePolicy(["noChange"]);
    const held = await createSurvey("Held", { age: 400 });
    const edited = await createSurvey("Edited", { age: 400 });
    await sweep();
    await ageNotice(held, WARN + 1);
    await ageNotice(edited, WARN + 1);
    const run = (await openRetentionRun(organizationId, "surveys"))!;
    const { noticeDueAtOrBefore } = getRetentionClockCutoffs(run.policy, run.now);
    await prisma.retentionExemption.create({
      data: { organizationId, entity: "surveys", surveyId: held, until: ago(-30), reason: "Audit" },
    });
    await setSurveyTimes(edited, { createdAt: ago(400), updatedAt: ago(0) });

    const context = { ...run, deadline: Date.now() + 60_000 };
    await expect(archiveDueSurvey(context, held, noticeDueAtOrBefore)).resolves.toBe(false);
    await expect(archiveDueSurvey(context, edited, noticeDueAtOrBefore)).resolves.toBe(false);
    expect(await prisma.survey.count({ where: { archivedAt: { not: null } } })).toBe(0);
  });

  test("re-checks under the lock that the notice has run its full warning", async () => {
    await enablePolicy(["noChange"]);
    const survey = await createSurvey("Old feedback", { age: 400 });
    await sweep();
    const run = (await openRetentionRun(organizationId, "surveys"))!;
    const { noticeDueAtOrBefore } = getRetentionClockCutoffs(run.policy, run.now);

    await expect(
      archiveDueSurvey({ ...run, deadline: Date.now() + 60_000 }, survey, noticeDueAtOrBefore)
    ).resolves.toBe(false);
  });

  test("a sweep after the archive does nothing: no email, no History row, a run without changes", async () => {
    await enablePolicy(["noChange"]);
    const stale = await createSurvey("Old feedback", { age: 400 });
    await sweep();
    await ageNotice(stale, WARN + 1);
    await sweep();
    expect(await isArchived(stale)).toBe(true);
    const before = await actions();
    expect(before).toEqual([
      ["notified", stale],
      ["archived", stale],
    ]);

    await sweep();

    expect(sendSurveyRetentionNoticeEmail).toHaveBeenCalledOnce();
    expect(await actions()).toEqual(before);
    expect(await latestRun()).toMatchObject({ hasChanges: false, finishedAt: expect.any(Date) });
  });

  test("restoring an archived survey restarts its period: a fresh notice, then the full warning", async () => {
    await enablePolicy(["noChange"]);
    const survey = await createSurvey("Old feedback", { age: 400 });
    await sweep();
    await ageNotice(survey, WARN + 1);
    await sweep();
    expect(await isArchived(survey)).toBe(true);

    await restoreSurvey(survey);
    const restored = await prisma.survey.findUniqueOrThrow({ where: { id: survey } });
    expect(restored.archivedAt).toBeNull();
    expect(Date.now() - restored.updatedAt.getTime()).toBeLessThan(60_000);
    const restoredAt = (
      await prisma.retentionSurveyRestore.findUniqueOrThrow({ where: { surveyId: survey } })
    ).restoredAt;
    expect(Math.abs(Date.now() - restoredAt.getTime())).toBeLessThan(60_000);

    // Right after the restore, nothing is due: its old notice is for a clock it no longer has.
    await sweep();
    expect(await isArchived(survey)).toBe(false);
    expect(sendSurveyRetentionNoticeEmail).toHaveBeenCalledOnce();

    // A full period less the warning later, it is warned again, and not archived on that notice. Each
    // step that should be due goes a few minutes past its boundary: `restoreSurvey` stamps the clock
    // with this process's time and the sweep compares it with the database's, which may drift apart.
    await travel(survey, PERIOD - WARN, CLOCK_MARGIN_MINUTES);
    await sweep();
    expect(sendSurveyRetentionNoticeEmail).toHaveBeenCalledTimes(2);
    expect(await isArchived(survey)).toBe(false);
    // The clock is the restore or the edit it made, whichever is later (two clocks, so either may lead).
    const [after, marker] = await Promise.all([
      prisma.survey.findUniqueOrThrow({ where: { id: survey } }),
      prisma.retentionSurveyRestore.findUniqueOrThrow({ where: { surveyId: survey } }),
    ]);
    expect((await notice(survey))?.clockAt).toEqual(
      new Date(Math.max(after.updatedAt.getTime(), marker.restoredAt.getTime()))
    );

    // A day short of the period and of the warning: still not archived.
    await travel(survey, WARN - 1);
    await sweep();
    expect(await isArchived(survey)).toBe(false);

    await travel(survey, 1, CLOCK_MARGIN_MINUTES);
    await sweep();
    expect(await isArchived(survey)).toBe(true);
    expect(sendSurveyRetentionNoticeEmail).toHaveBeenCalledTimes(2);
    expect(await actions()).toEqual([
      ["notified", survey],
      ["archived", survey],
      ["notified", survey],
      ["archived", survey],
    ]);
  });

  test("passes over an owner or creator who was deleted, left the organisation or is billing-only", async () => {
    await enablePolicy(["noChange"]);
    const otherOrganizationId = (await prisma.organization.create({ data: { name: "Other" } })).id;
    const user = async (name: string, role?: "owner" | "member" | "billing") => {
      const { id } = await prisma.user.create({ data: { name, email: `${name}@example.com` } });
      if (role)
        await prisma.membership.create({ data: { userId: id, organizationId, role, accepted: true } });
      return id;
    };
    await user("yan", "owner");
    const cleo = await user("cleo", "member");
    const [gone, alsoGone] = [await user("gone", "member"), await user("also-gone", "member")];
    // Removed from this organisation, still a member of another one.
    const remy = await user("remy");
    await prisma.membership.create({
      data: { userId: remy, organizationId: otherOrganizationId, role: "owner", accepted: true },
    });
    const bill = await user("bill", "billing");

    const surveyBy = async (name: string, owner: string, creator: string) => {
      const { id } = await prisma.survey.create({
        data: { name, workspaceId, ownerId: owner, createdBy: creator },
      });
      await setSurveyTimes(id, { createdAt: ago(400), updatedAt: ago(400) });
    };
    await surveyBy("Owner deleted", gone, cleo);
    await surveyBy("Owner removed", remy, cleo);
    await surveyBy("Owner billing-only", bill, cleo);
    await surveyBy("Both deleted", gone, alsoGone);
    await surveyBy("Both removed", remy, remy);
    await surveyBy("Both billing-only", bill, bill);
    await prisma.user.deleteMany({ where: { id: { in: [gone, alsoGone] } } });

    await sweep();

    const told = Object.fromEntries(
      vi
        .mocked(sendSurveyRetentionNoticeEmail)
        .mock.calls.flatMap(([email]) => email.archivedSurveys.map((survey) => [survey.name, email.email]))
    );
    expect(told).toEqual({
      "Owner deleted": "cleo@example.com",
      "Owner removed": "cleo@example.com",
      "Owner billing-only": "cleo@example.com",
      "Both deleted": "yan@example.com",
      "Both removed": "yan@example.com",
      "Both billing-only": "yan@example.com",
    });
  });

  test("a capped run handles up to its cap, and the next night the rest, none twice", async () => {
    caps.notices = 2;
    caps.actions = 2;
    await enablePolicy(["noChange"]);
    const surveys = [
      await createSurvey("Old 1", { age: 400 }),
      await createSurvey("Old 2", { age: 400 }),
      await createSurvey("Old 3", { age: 400 }),
    ];
    const told = () =>
      vi
        .mocked(sendSurveyRetentionNoticeEmail)
        .mock.calls.flatMap(([email]) => email.archivedSurveys.map((survey) => survey.name))
        .sort();
    const archivedCount = () => prisma.survey.count({ where: { archivedAt: { not: null } } });

    await sweep();
    expect(told()).toHaveLength(2);
    await sweep();
    expect(told()).toEqual(["Old 1", "Old 2", "Old 3"]);

    for (const survey of surveys) await ageNotice(survey, WARN + 1);
    await sweep();
    expect(await archivedCount()).toBe(2);
    await sweep();
    expect(await archivedCount()).toBe(3);
    await sweep();

    expect(told()).toEqual(["Old 1", "Old 2", "Old 3"]);
    const history = await actions();
    for (const action of ["notified", "archived"]) {
      expect(
        history
          .filter(([recorded]) => recorded === action)
          .map(([, targetId]) => targetId)
          .sort()
      ).toEqual([...surveys].sort());
    }
  });
});
