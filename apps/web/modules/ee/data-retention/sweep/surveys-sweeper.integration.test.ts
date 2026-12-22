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
import { queueAuditEventWithoutRequest } from "@/modules/ee/audit-logs/lib/handler";
import { sendSurveyRetentionNoticeEmail } from "@/modules/email";
import { restoreSurvey } from "@/modules/survey/lib/surveys";
import { openRetentionRun } from "./run";
import { sendSurveyNotices } from "./survey-notices";
import { createSurveysSweeper } from "./surveys-sweeper";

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

  /** History's record that the surveys policy archived it (what lets a restore start its period over). */
  const recordPolicyArchive = async (surveyId: string) => {
    const run = await prisma.retentionRun.create({
      data: { organizationId, entity: "surveys", startedAt: ago(1), finishedAt: ago(1) },
    });
    await prisma.retentionRunItem.create({
      data: { runId: run.id, targetType: "survey", targetId: surveyId, action: "archived" },
    });
  };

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

  test("notifies, then archives after the full warning, pausing a live survey", async () => {
    await enablePolicy(["noChange"]);
    const stale = await createSurvey("Old feedback", { age: 400 });
    const fresh = await createSurvey("New feedback", { age: 10 });

    await sweep();

    expect(sendSurveyRetentionNoticeEmail).toHaveBeenCalledOnce();
    expect(vi.mocked(sendSurveyRetentionNoticeEmail).mock.calls[0][0]).toMatchObject({
      archivedSurveys: [expect.objectContaining({ name: "Old feedback" })],
      responseDeletions: [],
    });
    expect((await prisma.survey.findUniqueOrThrow({ where: { id: stale } })).archivedAt).toBeNull();

    await ageNotice(stale, WARN + 1);
    await sweep();

    const archived = await prisma.survey.findUniqueOrThrow({ where: { id: stale } });
    expect(archived).toMatchObject({ archivedAt: expect.any(Date), status: "paused" });
    expect((await prisma.survey.findUniqueOrThrow({ where: { id: fresh } })).archivedAt).toBeNull();
    expect(queueAuditEventWithoutRequest).toHaveBeenCalledWith(
      expect.objectContaining({ action: "archived", targetId: stale, userType: "system" })
    );
    const items = await prisma.retentionRunItem.findMany({ orderBy: { run: { startedAt: "asc" } } });
    expect(items.map((item) => item.action)).toEqual(["notified", "archived"]);
  });

  test("a survey changed between the sweep's read and its claim gets a void notice, and a new one before any archive", async () => {
    await enablePolicy(["noChange"]);
    const stale = await createSurvey("Old feedback", { age: 400 });
    // The sweep reads the survey as untouched for 400 days and plans its notice from that clock...
    const run = (await openRetentionRun(organizationId, "surveys"))!;
    const plan = await createSurveysSweeper(async (_actor, ids) => new Set(ids))({
      ...run,
      deadline: Date.now() + 60_000,
    });
    // ...then the survey is edited before the notice is claimed. Still old enough to be due, so the
    // email's date can't be told apart from a valid one, but it was computed from the old clock.
    await setSurveyTimes(stale, { createdAt: ago(400), updatedAt: ago(380) });
    await sendSurveyNotices(organizationId, [plan.surveyNotices!], Date.now() + 60_000);
    await prisma.retentionRun.update({ where: { id: run.runId }, data: { finishedAt: new Date() } });
    const raced = (await notice(stale))!;
    expect(raced.deliveredAt).not.toBeNull();
    // Stamped with the clock the sweep read (400 days), not the one the survey has now (380).
    expect(raced.clockAt!.getTime()).toBeLessThan(ago(399).getTime());

    // Its warning has run, but it was given for a clock the survey no longer has: no archive, a new
    // notice for the survey's clock now.
    await ageNotice(stale, WARN + 1);
    await sweep();

    expect((await prisma.survey.findUniqueOrThrow({ where: { id: stale } })).archivedAt).toBeNull();
    expect(sendSurveyRetentionNoticeEmail).toHaveBeenCalledTimes(2);
    expect((await notice(stale))?.clockAt?.getTime()).toBe(
      (await prisma.survey.findUniqueOrThrow({ where: { id: stale } })).updatedAt.getTime()
    );
  });

  test("a recent response keeps a survey under 'no response'; it doesn't count without that condition", async () => {
    const answered = await createSurvey("Answered", { age: 400 });
    await prisma.response.create({ data: { surveyId: answered, createdAt: ago(5) } });
    await setSurveyTimes(answered, { createdAt: ago(400), updatedAt: ago(400) });

    await enablePolicy(["noResponse", "noChange"]);
    await sweep();
    expect(sendSurveyRetentionNoticeEmail).not.toHaveBeenCalled();

    await prisma.retentionPolicy.update({
      where: { organizationId_entity: { organizationId, entity: "surveys" } },
      data: { conditions: ["noChange"] },
    });
    await sweep();
    expect(sendSurveyRetentionNoticeEmail).toHaveBeenCalledOnce();
  });

  test("activity after the notice moves the clock: the survey is not archived", async () => {
    await enablePolicy(["noChange"]);
    const survey = await createSurvey("Old feedback", { age: 400 });
    await sweep();
    await ageNotice(survey, WARN + 1);
    // Edited a moment ago: the clock moved past the notice.
    await setSurveyTimes(survey, { createdAt: ago(400), updatedAt: ago(1) });

    await sweep();

    expect((await prisma.survey.findUniqueOrThrow({ where: { id: survey } })).archivedAt).toBeNull();
    expect(sendSurveyRetentionNoticeEmail).toHaveBeenCalledOnce();
  });

  test("an exemption on either policy holds the survey, and History shows the skip once", async () => {
    await enablePolicy(["noChange"]);
    const survey = await createSurvey("Old feedback", { age: 400 });
    await prisma.retentionExemption.create({
      data: { organizationId, entity: "responses", surveyId: survey, until: ago(-30), reason: "Audit" },
    });

    await sweep();
    await sweep();

    expect(sendSurveyRetentionNoticeEmail).not.toHaveBeenCalled();
    expect(await prisma.retentionRunItem.findMany()).toEqual([
      expect.objectContaining({ action: "skipped", skipReason: "exempt", targetId: survey }),
    ]);
  });

  test("an exemption revoked after the run opened voids the notice: no archive", async () => {
    await enablePolicy(["noChange"]);
    const survey = await createSurvey("Old feedback", { age: 400 });
    await sweep();
    await ageNotice(survey, WARN + 1);
    await prisma.retentionExemption.create({
      data: {
        organizationId,
        entity: "surveys",
        surveyId: survey,
        until: ago(-30),
        revokedAt: new Date(Date.now() + 60_000),
        reason: "Audit",
      },
    });

    await sweep();

    expect((await prisma.survey.findUniqueOrThrow({ where: { id: survey } })).archivedAt).toBeNull();
    expect(sendSurveyRetentionNoticeEmail).toHaveBeenCalledTimes(2);
  });

  test("a notice from before the survey's clock last moved is void and replaced", async () => {
    await enablePolicy(["noChange"]);
    const survey = await createSurvey("Old feedback", { age: 400 });
    await sweep();
    // The notice went out long ago, and the survey was edited after it (still long enough ago to be due).
    await ageNotice(survey, 395);
    await setSurveyTimes(survey, { createdAt: ago(400), updatedAt: ago(380) });

    await sweep();

    expect((await prisma.survey.findUniqueOrThrow({ where: { id: survey } })).archivedAt).toBeNull();
    expect(sendSurveyRetentionNoticeEmail).toHaveBeenCalledTimes(2);
  });

  test("'created before' holds back a survey created within the period, however old its last edit", async () => {
    await enablePolicy(["noChange", "createdBefore"]);
    const recent = await createSurvey("Recent", { age: 400 });
    await setSurveyTimes(recent, { createdAt: ago(100), updatedAt: ago(400) });
    const old = await createSurvey("Old", { age: 400 });

    await sweep();

    expect(vi.mocked(sendSurveyRetentionNoticeEmail).mock.calls[0][0].archivedSurveys).toEqual([
      expect.objectContaining({ name: "Old" }),
    ]);
    expect(await notice(recent)).toBeNull();
    expect(await notice(old)).not.toBeNull();
  });

  // Decided 13 Oct (Tiago): each condition reads only its own date, so an unticked one never holds a
  // survey back; ticked together, all must hold.
  describe("each condition decides on its own date, and only ticked ones count", () => {
    const fixtures = async () => {
      const survey = async (
        name: string,
        { created, updated, answered }: { created: number; updated: number; answered?: number }
      ) => {
        const id = await createSurvey(name, { age: created });
        if (answered !== undefined) {
          await prisma.response.create({ data: { surveyId: id, createdAt: ago(answered) } });
        }
        await setSurveyTimes(id, { createdAt: ago(created), updatedAt: ago(updated) });
        return [name, id] as const;
      };
      return Object.fromEntries([
        await survey("Edited lately", { created: 400, updated: 5 }),
        await survey("Answered lately", { created: 400, updated: 400, answered: 5 }),
        await survey("Created lately", { created: 100, updated: 100 }),
        await survey("Untouched", { created: 400, updated: 400, answered: 400 }),
      ]);
    };

    test.each<[RetentionSurveyCondition[], string[]]>([
      [["noResponse"], ["Edited lately", "Untouched"]],
      [["noChange"], ["Answered lately", "Untouched"]],
      [["createdBefore"], ["Edited lately", "Answered lately", "Untouched"]],
      [["noResponse", "noChange"], ["Untouched"]],
      [
        ["noChange", "createdBefore"],
        ["Answered lately", "Untouched"],
      ],
      [["noResponse", "noChange", "createdBefore"], ["Untouched"]],
    ])("%j warns about %j", async (conditions, expected) => {
      const surveys = await fixtures();
      await enablePolicy(conditions);

      await sweep();

      const warned = await prisma.retentionNotice.findMany({ where: { entity: "surveys" } });
      const names = Object.entries(surveys)
        .filter(([, id]) => warned.some((row) => row.surveyId === id))
        .map(([name]) => name);
      expect(names.sort()).toEqual([...expected].sort());
    });
  });

  test("a restore under 'no response' alone starts the period over, though no edit counts", async () => {
    await enablePolicy(["noResponse"]);
    const survey = await createSurvey("Old feedback", { age: 400 });
    await prisma.survey.update({ where: { id: survey }, data: { archivedAt: ago(1) } });
    await recordPolicyArchive(survey);
    await setSurveyTimes(survey, { createdAt: ago(400), updatedAt: ago(400) });

    await restoreSurvey(survey);
    // Wind the edit the restore made back: only the restore itself may hold the survey.
    await setSurveyTimes(survey, { createdAt: ago(400), updatedAt: ago(400) });
    await sweep();
    expect(await notice(survey)).toBeNull();
    expect(await prisma.retentionExemption.count()).toBe(0);

    await travel(survey, PERIOD - WARN, CLOCK_MARGIN_MINUTES);
    await sweep();
    expect(await notice(survey)).not.toBeNull();
  });

  test("a restore under 'created before' alone exempts the survey for a period instead", async () => {
    await enablePolicy(["createdBefore"]);
    const survey = await createSurvey("Old feedback", { age: 400 });
    await prisma.survey.update({ where: { id: survey }, data: { archivedAt: ago(1) } });
    await recordPolicyArchive(survey);

    await restoreSurvey(survey, { restoredById: ownerId });
    await sweep();

    expect(await notice(survey)).toBeNull();
    expect(await prisma.retentionRunItem.findMany({ where: { action: "skipped" } })).toEqual([
      expect.objectContaining({ action: "skipped", skipReason: "exempt", targetId: survey }),
    ]);
  });
});
