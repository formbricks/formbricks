import { vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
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
    checkLicence: async () => true,
    sweepers: { surveys: createSurveysSweeper(async (_actor, ids) => new Set(ids)) },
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

export { caps };
