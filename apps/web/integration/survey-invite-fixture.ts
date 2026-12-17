import { prisma } from "@formbricks/database";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { issueSurveyInviteToken } from "@/modules/survey-invites/lib/token";

/**
 * A link survey that reads its Embedded Data in each of the ways ADR 0095 tells apart, and invites on it, for
 * the invite link's integration tests (spec 5.1, Testing Decisions seam 1).
 *
 * Fields: `agent` is read by block 1's rule (logic), `order` is recalled in question 2's headline, `segment`
 * is read only by a quota, `mailTo` is read by nothing (as a follow-up's recipient would be), and `plan` is
 * locked with the default "basic". Question 1 is `rating`, question 2 is `comment`.
 */

export const INVITE_FIXTURE_QUESTIONS = { rating: "rating", comment: "comment" } as const;

const FIELDS = [
  { name: "agent" },
  { name: "order" },
  { name: "segment" },
  { name: "mailTo" },
  { name: "plan", locked: true },
] as const;

export type TInviteFixture = {
  organizationId: string;
  workspaceId: string;
  surveyId: string;
};

export const seedInviteSurvey = async (
  options: { status?: "inProgress" | "paused" | "completed" | "draft"; pin?: string | null } = {}
): Promise<TInviteFixture> => {
  const organization = await prisma.organization.create({
    data: {
      name: "ACME Inc.",
      billing: { create: { limits: { workspaces: null, monthly: { responses: null, workflowRuns: null } } } },
    },
    select: { id: true },
  });
  const { workspaceId } = await createWorkspaceWithContactDirectory(organization.id, "Retail Banking");

  const survey = await prisma.survey.create({
    data: {
      name: "Delivery feedback",
      type: "link",
      status: options.status ?? "inProgress",
      pin: options.pin ?? null,
      workspaceId,
      blocks: [
        {
          id: "inviteblock0000000000001",
          name: "Rating",
          elements: [
            {
              id: INVITE_FIXTURE_QUESTIONS.rating,
              type: TSurveyElementTypeEnum.OpenText,
              headline: { default: "How was your delivery?" },
              required: false,
              inputType: "text",
              charLimit: { enabled: false },
            },
          ],
          logic: [
            {
              id: "invitelogicrule000000001",
              conditions: {
                id: "invitelogicgroup00000001",
                connector: "and",
                conditions: [
                  {
                    id: "invitelogiccond000000001",
                    leftOperand: { type: "hiddenField", value: "agent" },
                    operator: "equals",
                    rightOperand: { type: "static", value: "Kim" },
                  },
                ],
              },
              actions: [{ id: "invitelogicaction0000001", objective: "requireAnswer", target: "comment" }],
            },
          ],
        },
        {
          id: "inviteblock0000000000002",
          name: "Comment",
          elements: [
            {
              id: INVITE_FIXTURE_QUESTIONS.comment,
              type: TSurveyElementTypeEnum.OpenText,
              headline: { default: "Anything about order #recall:order/fallback:your order#?" },
              required: false,
              inputType: "text",
              charLimit: { enabled: false },
            },
          ],
        },
      ],
      endings: [{ id: "inviteending000000000001", type: "endScreen", headline: { default: "Thanks!" } }],
    },
    select: { id: true },
  });

  for (const [order, field] of FIELDS.entries()) {
    const locked = "locked" in field && field.locked;
    const row = await prisma.embeddedData.create({
      data: {
        name: field.name,
        source: "ingested",
        dataType: "string",
        locked,
        defaultValue: locked ? "basic" : undefined,
        surveyId: survey.id,
        workspaceId,
      },
      select: { id: true },
    });
    await prisma.surveyEmbeddedData.create({
      data: { workspaceId, surveyId: survey.id, embeddedDataId: row.id, storageKey: field.name, order },
    });
  }

  await prisma.surveyQuota.create({
    data: {
      surveyId: survey.id,
      name: "Premium",
      limit: 100,
      logic: {
        connector: "and",
        conditions: [
          {
            id: "invitequotacond000000001",
            leftOperand: { type: "hiddenField", value: "segment" },
            operator: "equals",
            rightOperand: { type: "static", value: "premium" },
          },
        ],
      },
      action: "continueSurvey",
      countPartialSubmissions: true,
    },
  });

  return { organizationId: organization.id, workspaceId, surveyId: survey.id };
};

/**
 * A quota on the fixture's survey that is already full and ends the survey: a response whose `segment` is
 * "vip" is finished by quota evaluation, not by the call that saved it.
 */
export const seedEndingQuota = async ({ surveyId }: Pick<TInviteFixture, "surveyId">): Promise<void> => {
  await prisma.surveyQuota.create({
    data: {
      surveyId,
      name: "VIP",
      limit: 0,
      logic: {
        connector: "and",
        conditions: [
          {
            id: "invitequotacond000000002",
            leftOperand: { type: "hiddenField", value: "segment" },
            operator: "equals",
            rightOperand: { type: "static", value: "vip" },
          },
        ],
      },
      action: "endSurvey",
      endingCardId: "inviteending000000000001",
      countPartialSubmissions: true,
    },
  });
};

export const seedInvite = async (
  { surveyId, workspaceId }: Pick<TInviteFixture, "surveyId" | "workspaceId">,
  data: {
    embeddedData?: Record<string, string>;
    contactId?: string | null;
    expiresAt?: Date | null;
    openedAt?: Date | null;
    revokedAt?: Date | null;
    completedAt?: Date | null;
  } = {}
): Promise<{ id: string; token: string }> => {
  const { token, hash, encrypted } = issueSurveyInviteToken();
  const invite = await prisma.surveyInvite.create({
    data: {
      surveyId,
      workspaceId,
      tokenHash: hash,
      tokenEncrypted: encrypted,
      source: "api",
      embeddedData: data.embeddedData ?? {},
      contactId: data.contactId ?? null,
      expiresAt: data.expiresAt ?? null,
      openedAt: data.openedAt ?? null,
      revokedAt: data.revokedAt ?? null,
      completedAt: data.completedAt ?? null,
    },
    select: { id: true },
  });
  return { id: invite.id, token };
};

/** The invite's timestamps, as the API reads them. */
export const inviteTimestamps = (inviteId: string) =>
  prisma.surveyInvite.findUniqueOrThrow({
    where: { id: inviteId },
    select: { openedAt: true, startedAt: true, completedAt: true, revokedAt: true },
  });
