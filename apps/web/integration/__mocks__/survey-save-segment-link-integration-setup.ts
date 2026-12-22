import { vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  createDefaultAttributeKeys,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { selectSurvey } from "@/lib/survey/service";
import { transformPrismaSurvey } from "@/lib/survey/utils";
import type { TSurveyActorContext } from "@/lib/survey/visibility/actor-context";

/**
 * ENG-6957 against real Postgres: a survey save changes the saved survey's targeting only.
 *
 * The editor save, its autosave and the v1 management PUT all reach `updateSurveyInternal` with the
 * survey's `segment` as the client sent it. Trusting it let a member who may write their own survey
 * change another survey's targeting, a Restricted one included: connect it to their segment
 * (`segment.surveys`), overwrite the filters of a segment it uses (`segment.id`), or delete its private
 * segment (a save that leaves app targeting). The unit suite mocks Prisma, so only a real database shows
 * which rows the save actually moved.
 *
 * Fixture: W is the member's own app survey, R a Restricted app survey owned by the organization owner,
 * each with its own private segment. `shared` is a shared segment.
 */

export const BLOCKS = [
  {
    id: "clbk1234567890123456786957",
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

// These tests are about which segment a save may write or link (ENG-6957), on an organization that
// may use advanced targeting. The Contacts-licence rule on those writes (ENG-7267) has its own tests.
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: async () => true,
}));

export const EMAIL_FILTER = [
  {
    id: "clfilter00000000000006957",
    connector: null,
    resource: {
      id: "clresrc000000000000006957",
      root: { type: "attribute", contactAttributeKey: "email" },
      qualifier: { operator: "equals" },
      value: "someone@example.com",
    },
  },
];

export let workspaceId: string;
let ownerId: string;
let memberId: string;
export const ids = { W: "", R: "", segmentW: "", segmentR: "", shared: "" };

export const member = (): TSurveyActorContext => ({
  enforced: true,
  isOrganizationAdmin: false,
  kind: "user",
  userId: memberId,
});

export const seed = async (): Promise<void> => {
  const organization = await prisma.organization.create({ data: { name: "ENG-6957 Org" } });
  // Segments belong to the workspace's contact directory (ENG-7496).
  let directoryId: string;
  ({ workspaceId, directoryId } = await createWorkspaceWithContactDirectory(
    organization.id,
    "ENG-6957 Workspace"
  ));
  // The saves name `email`, and a survey save refuses a key its directory lacks (ENG-7746).
  await createDefaultAttributeKeys(directoryId);
  ownerId = (await prisma.user.create({ data: { name: "Owner", email: "owner@eng6957.test" } })).id;
  memberId = (await prisma.user.create({ data: { name: "Member", email: "member@eng6957.test" } })).id;

  const createAppSurvey = async (name: string, extra: Record<string, unknown> = {}) => {
    const surveyId = (
      await prisma.survey.create({
        data: { name, type: "app", status: "draft", workspaceId, blocks: BLOCKS as never, ...extra },
        select: { id: true },
      })
    ).id;
    const segmentId = (
      await prisma.segment.create({
        data: {
          title: surveyId,
          isPrivate: true,
          filters: [],
          workspaceId,
          surveys: { connect: { id: surveyId } },
        },
        select: { id: true },
      })
    ).id;
    return { surveyId, segmentId };
  };

  const w = await createAppSurvey("W");
  const r = await createAppSurvey("R", { visibility: "restricted", ownerId });
  ids.W = w.surveyId;
  ids.segmentW = w.segmentId;
  ids.R = r.surveyId;
  ids.segmentR = r.segmentId;
  ids.shared = (
    await prisma.segment.create({
      data: { title: "Shared", isPrivate: false, filters: [], workspaceId },
      select: { id: true },
    })
  ).id;
};

export const loadSurvey = async (surveyId: string): Promise<TSurvey> =>
  prisma.survey
    .findUniqueOrThrow({ where: { id: surveyId }, select: selectSurvey })
    .then((survey) => transformPrismaSurvey<TSurvey>(survey));

export const segmentIdOf = async (surveyId: string) =>
  (await prisma.survey.findUniqueOrThrow({ where: { id: surveyId }, select: { segmentId: true } })).segmentId;
