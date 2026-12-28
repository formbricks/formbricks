import { vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma, type RetentionSurveyCondition } from "@formbricks/database/prisma";
import { resetDb } from "@/integration/reset-db";
import { sendSurveyRetentionNoticeEmail } from "@/modules/email";
import { createSurveysSweeper } from "../surveys-sweeper";
import { runDataRetentionSweep } from "../sweep";

// Per-run caps a test can shrink; read through getters, so the sweep sees the current value.
const caps = vi.hoisted(() => ({ notices: 0, actions: 0 }));
vi.mock("../constants", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../constants")>();
  return {
    ...actual,
    get RETENTION_NOTICES_PER_RUN() {
      return caps.notices || actual.RETENTION_NOTICES_PER_RUN;
    },
    get RETENTION_ACTIONS_PER_RUN() {
      return caps.actions || actual.RETENTION_ACTIONS_PER_RUN;
    },
  };
});
vi.mock("@/modules/email", () => ({ sendSurveyRetentionNoticeEmail: vi.fn() }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEventWithoutRequest: vi.fn().mockResolvedValue(undefined),
}));

const DAY = 24 * 60 * 60 * 1000;
export const ago = (days: number) => new Date(Date.now() - days * DAY);
export const WARN = 30;
export const PERIOD = 365;
/** How far past its boundary a step that should be due goes, against host/database clock drift. */
export const CLOCK_MARGIN_MINUTES = 10;

/** A survey's timestamps are written raw: Prisma would stamp `updated_at` with now. */
export const setSurveyTimes = (
  surveyId: string,
  { createdAt, updatedAt }: { createdAt: Date; updatedAt: Date }
) =>
  prisma.$executeRaw`UPDATE "Survey" SET "created_at" = ${createdAt}, "updated_at" = ${updatedAt} WHERE "id" = ${surveyId}`;

export const sweep = () =>
  runDataRetentionSweep({
    checkLicence: () => Promise.resolve(true),
    sweepers: { surveys: createSurveysSweeper((_actor, ids) => Promise.resolve(new Set(ids))) },
  });

export const notice = (surveyId: string) =>
  prisma.retentionNotice.findUnique({ where: { surveyId_entity: { surveyId, entity: "surveys" } } });

export const ageNotice = (surveyId: string, days: number) =>
  prisma.retentionNotice.update({
    where: { surveyId_entity: { surveyId, entity: "surveys" } },
    data: { sentAt: ago(days), deliveredAt: ago(days) },
  });

/**
 * As if `days` (and `minutes`) went by for this survey: its clocks (its timestamps, its responses and
 * its last restore) and its notice move that far into the past.
 */
export const travel = async (surveyId: string, days: number, minutes = 0) => {
  const by = Prisma.sql`make_interval(days => ${days}::int, mins => ${minutes}::int)`;
  await prisma.$executeRaw`
      UPDATE "Survey" SET "created_at" = "created_at" - ${by}, "updated_at" = "updated_at" - ${by}
      WHERE "id" = ${surveyId}`;
  await prisma.$executeRaw`
      UPDATE "Response" SET "created_at" = "created_at" - ${by} WHERE "surveyId" = ${surveyId}`;
  await prisma.$executeRaw`
      UPDATE "RetentionSurveyRestore" SET "restoredAt" = "restoredAt" - ${by} WHERE "surveyId" = ${surveyId}`;
  await prisma.$executeRaw`
      UPDATE "RetentionNotice"
      SET "sentAt" = "sentAt" - ${by}, "deliveredAt" = "deliveredAt" - ${by}, "clockAt" = "clockAt" - ${by}
      WHERE "surveyId" = ${surveyId}`;
};

export let organizationId: string;

export let workspaceId: string;

export let ownerId: string;

export const createSurvey = async (
  name: string,
  { age, status }: { age: number; status?: "inProgress" | "draft" }
) => {
  const id = (
    await prisma.survey.create({ data: { name, workspaceId, ownerId, status: status ?? "inProgress" } })
  ).id;
  await setSurveyTimes(id, { createdAt: ago(age), updatedAt: ago(age) });
  return id;
};

export const enablePolicy = (conditions: RetentionSurveyCondition[]) =>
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

export const resetSurveysSweeperMocks = async () => {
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
};

export { caps };
