import { vi } from "vitest";
import { prisma } from "@formbricks/database";
import { resetDb } from "@/integration/reset-db";
import { sendSurveyRetentionNoticeEmail } from "@/modules/email";
import { deleteFile, deleteSurveyUploadFolder } from "@/modules/storage/service";
import { createResponsesSweeper } from "../responses-sweeper";
import { runDataRetentionSweep } from "../sweep";

vi.mock("@/modules/email", () => ({ sendSurveyRetentionNoticeEmail: vi.fn() }));
vi.mock("@/modules/storage/service", () => ({ deleteFile: vi.fn(), deleteSurveyUploadFolder: vi.fn() }));
vi.mock("@/modules/hub/service", () => ({ deleteFeedbackRecord: vi.fn(), listFeedbackRecords: vi.fn() }));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({
  queueAuditEventWithoutRequest: vi.fn().mockResolvedValue(undefined),
}));

const DAY = 24 * 60 * 60 * 1000;
export const ago = (days: number) => new Date(Date.now() - days * DAY);
// warnDays 30, periodDays 365: due for the reminder after 335 days, for deletion after 365.
export const WARN = 30;
export const PERIOD = 365;

export let organizationId: string;
export let workspaceId: string;
export let ownerId: string;
export let surveyId: string;
let readable: Set<string> | null;
/** Lets only these users read the survey; every test starts with everyone able to. */
export const setReadableBy = (userIds: string[]) => {
  readable = new Set(userIds);
};

export const canRead = (actor: { id: string }, surveyIds: ReadonlyArray<string>) =>
  Promise.resolve(new Set(surveyIds.filter(() => readable === null || readable.has(actor.id))));

export const sweep = () =>
  runDataRetentionSweep({
    checkLicence: () => Promise.resolve(true),
    sweepers: { responses: createResponsesSweeper(canRead) },
  });

export const addUser = async (
  email: string,
  role: "owner" | "manager" | "member" | "billing",
  isActive = true
) => {
  const user = await prisma.user.create({ data: { name: email, email, isActive, locale: "en-US" } });
  await prisma.membership.create({ data: { userId: user.id, organizationId, role, accepted: true } });
  return user.id;
};

export const addResponses = (ages: number[], survey = surveyId) =>
  prisma.response.createMany({ data: ages.map((age) => ({ surveyId: survey, createdAt: ago(age) })) });

export const resetResponsesSweeperData = async () => {
  vi.clearAllMocks();
  await resetDb();
  readable = null;
  vi.mocked(sendSurveyRetentionNoticeEmail).mockResolvedValue(true);
  vi.mocked(deleteFile).mockResolvedValue({ ok: true, data: undefined } as never);
  vi.mocked(deleteSurveyUploadFolder).mockResolvedValue(true);

  organizationId = (await prisma.organization.create({ data: { name: "Acme" } })).id;
  workspaceId = (await prisma.workspace.create({ data: { name: "Europe", organizationId } })).id;
  await prisma.feedbackDirectory.create({ data: { name: "Main", organizationId } });
  ownerId = await addUser("owner@example.com", "member");
  surveyId = (await prisma.survey.create({ data: { name: "Site visit", workspaceId, ownerId } })).id;
  await prisma.retentionPolicy.create({
    data: {
      organizationId,
      entity: "responses",
      enabled: true,
      enabledAt: ago(1000),
      warnDays: WARN,
      periodDays: PERIOD,
    },
  });
};
