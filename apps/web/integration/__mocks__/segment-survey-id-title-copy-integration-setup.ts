import { beforeEach, expect, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import {
  createDefaultAttributeKeys,
  createWorkspaceOnContactDirectory,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";
import { drainAuthzedOutbox } from "@/lib/authzed/outbox-processor";
import { selectSurvey, updateSurveyInternal } from "@/lib/survey/service";
import { transformPrismaSurvey } from "@/lib/survey/utils";

/**
 * ENG-7561 against real Postgres and SpiceDB. A survey's private targeting segment is found by its title,
 * the survey's id. ENG-6956 refuses a segment titled with the id of a survey of the same contact directory,
 * but a copy into another directory wrote the source's title unchecked, and the app save then connected
 * whatever segment held the id, a shared one included. The unit suites mock Prisma, so only a real database
 * shows the `(directoryId, title)` index the copy and the connect meet on.
 */

vi.mock("@/lingodotdev/server", () => ({ getTranslate: async () => (key: string) => key }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: async () => true,
}));

const BLOCKS = [
  {
    id: "clbk1234567890123456780001",
    name: "Main Block",
    elements: [
      {
        id: "satisfaction",
        type: "openText",
        headline: { default: "What should we improve?" },
        required: true,
        inputType: "text",
        charLimit: { enabled: false },
      },
    ],
  },
];

export type TSeed = Awaited<ReturnType<typeof seed>>;

/**
 * Workspace A (directory DA) and workspace B (directory DB) of one organization, with a member who can
 * write both; A2 shares A's directory and Bare has none (decision 3).
 */
const seed = async () => {
  const organization = await prisma.organization.create({ data: { name: "ENG-7561 Org" } });
  const owner = await prisma.user.create({ data: { email: "owner@eng-7561.test", name: "Owner" } });
  await prisma.membership.create({
    data: { accepted: true, organizationId: organization.id, role: "owner", userId: owner.id },
  });
  const a = await createWorkspaceWithContactDirectory(organization.id, "A");
  const b = await createWorkspaceWithContactDirectory(organization.id, "B");
  const a2 = await createWorkspaceOnContactDirectory(organization.id, a.directoryId, "A2");
  // The attacker's filters name `email`, which a segment's directory must hold (filters are checked
  // against the directory's attribute keys).
  await createDefaultAttributeKeys(a.directoryId);
  await createDefaultAttributeKeys(b.directoryId);
  const bare = (await prisma.workspace.create({ data: { name: "Bare", organizationId: organization.id } }))
    .id;
  expect(await drainAuthzedOutbox()).toMatchObject({ deadLettered: 0, failed: 0, status: "drained" });

  const actionClasses = new Map<string, string>();
  /** A survey of the workspace; its trigger lets a save publish it as an app survey. */
  const survey = async (
    workspaceId: string,
    name: string,
    type: "app" | "link",
    status: "draft" | "inProgress" = "inProgress"
  ) => {
    if (!actionClasses.has(workspaceId)) {
      actionClasses.set(
        workspaceId,
        (
          await prisma.actionClass.create({
            data: { name: "Opened", type: "code", key: "opened", workspaceId },
            select: { id: true },
          })
        ).id
      );
    }
    return (
      await prisma.survey.create({
        data: {
          name,
          type,
          status,
          workspaceId,
          blocks: BLOCKS as never,
          triggers: { create: { actionClassId: actionClasses.get(workspaceId)! } },
        },
        select: { id: true },
      })
    ).id;
  };

  return {
    organizationId: organization.id,
    ownerId: owner.id,
    a,
    b,
    a2,
    bare,
    survey,
    /** The id the attacker titles a segment with: a survey they cannot write, in the target workspace. */
    victimIn: (workspaceId: string, status: "draft" | "inProgress" = "inProgress") =>
      survey(workspaceId, "Victim", "link", status),
  };
};

const loadSurvey = async (surveyId: string) =>
  transformPrismaSurvey<TSurvey>(
    await prisma.survey.findUniqueOrThrow({ where: { id: surveyId }, select: selectSurvey })
  );

/** The owner switches the survey to an app survey: the editor saves it with no segment. */
export const switchToApp = async (surveyId: string, skipValidation: boolean) =>
  updateSurveyInternal({ ...(await loadSurvey(surveyId)), type: "app", segment: null }, skipValidation);

export const segmentOfSurvey = async (surveyId: string) => {
  const { segment } = await prisma.survey.findUniqueOrThrow({
    where: { id: surveyId },
    select: { segment: { select: { id: true, title: true, isPrivate: true, filters: true } } },
  });
  return segment;
};

export const readSegment = (id: string) =>
  prisma.segment.findUniqueOrThrow({
    where: { id },
    select: {
      title: true,
      isPrivate: true,
      filters: true,
      directoryId: true,
      surveys: { select: { id: true } },
    },
  });

/** Every segment titled with a survey id the attacker cannot reach, so any link to one is a plant. */
export const expectOwnPrivateSegment = async (surveyId: string) => {
  const segment = await segmentOfSurvey(surveyId);
  expect(segment).toMatchObject({ title: surveyId, isPrivate: true, filters: [] });
};

export let s: TSeed;

beforeEach(async () => {
  await resetDb();
  await synchronizeAuthzedIntegrationFixture();
  s = await seed();
});
