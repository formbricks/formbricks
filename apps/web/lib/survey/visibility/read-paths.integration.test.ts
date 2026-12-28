import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { getResponsesByWorkspaceIds } from "@/app/api/v1/management/responses/lib/response";
import { getSurveys as getV1Surveys } from "@/app/api/v1/management/surveys/lib/surveys";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";
import {
  clearProjectionScopeReady,
  resetSurveyVisibilityReadinessMemo,
  setProjectionScopeReady,
} from "@/lib/authzed/scope-readiness";
import { getDisplayCountByContactId } from "@/lib/display/service";
import { getResponseCountByContactId } from "@/lib/response/service";
import { getSurveys, getSurveysByIds } from "@/lib/survey/service";
import { getTagsOnResponsesCount } from "@/lib/tagOnResponse/service";
import { getResponses as getV2Responses } from "@/modules/api/v2/management/responses/lib/response";
import { getContactActivityPage } from "@/modules/ee/contacts/[contactId]/lib/activity-page";
import { getSurveysWithSlugsByOrganizationId } from "@/modules/survey/lib/slug";
import { getUserVisibleSurveyWhere, getUserWritableSurveyWhere } from "./actor-context";
import { API_KEY_SURVEY_ACTOR, canApiKeyReachSurveyResource, getApiKeyVisibleSurveyWhere } from "./api-key";

/**
 * ENG-3282, Gate E: the read paths outside `/api/v3/surveys` against a real PostgreSQL and SpiceDB.
 * Five principals — the survey's owner, an organization manager, a collaborator, a plain read member and a
 * manage-level API key — over one workspace-visible and one restricted survey, each with a tagged response from the
 * same contact. Clearing readiness must preserve the same visibility restrictions on every path.
 */
const ids = {
  apiKey: "",
  collaborator: "",
  contact: "",
  manager: "",
  member: "",
  organization: "",
  owner: "",
  privateSurvey: "",
  tag: "",
  visibleSurvey: "",
  workspace: "",
};

const setMarker = async (ready: boolean): Promise<void> => {
  await (ready ? setProjectionScopeReady("survey", "integration") : clearProjectionScopeReady("survey"));
  resetSurveyVisibilityReadinessMemo();
};

const bothSurveys = () => [ids.visibleSurvey, ids.privateSurvey].sort();

const idsOf = (rows: ReadonlyArray<{ id: string }>) => rows.map(({ id }) => id).sort();
const surveyIdsOf = (rows: ReadonlyArray<{ surveyId: string }>) =>
  [...new Set(rows.map(({ surveyId }) => surveyId))].sort();

beforeAll(async () => {
  await resetDb();
  const organization = await prisma.organization.create({ data: { name: "Read Paths Org" } });
  // On a contact directory, as every migrated workspace is: contact reads are scoped by it.
  const { workspaceId } = await createWorkspaceWithContactDirectory(organization.id, "Read Paths");
  ids.organization = organization.id;
  ids.workspace = workspaceId;

  const makeUser = async (label: string, role: "manager" | "member", permission?: "read" | "readWrite") => {
    const user = await prisma.user.create({ data: { email: `${label}@read-paths.test`, name: label } });
    await prisma.membership.create({
      data: { accepted: true, organizationId: organization.id, role, userId: user.id },
    });
    if (permission) {
      const team = await prisma.team.create({ data: { name: label, organizationId: organization.id } });
      await prisma.teamUser.create({ data: { role: "contributor", teamId: team.id, userId: user.id } });
      await prisma.workspaceTeam.create({ data: { permission, teamId: team.id, workspaceId } });
    }
    return user.id;
  };
  ids.owner = await makeUser("owner", "member", "readWrite");
  ids.member = await makeUser("member", "member", "read");
  ids.manager = await makeUser("manager", "manager");
  ids.collaborator = await makeUser("collaborator", "member", "read");

  const apiKey = await prisma.apiKey.create({
    data: { hashedKey: "read-paths-hash", label: "key", organizationId: organization.id },
  });
  await prisma.apiKeyWorkspace.create({
    data: { apiKeyId: apiKey.id, permission: "manage", workspaceId },
  });
  ids.apiKey = apiKey.id;

  const contact = await prisma.contact.create({ data: { workspaceId } });
  const tag = await prisma.tag.create({ data: { name: "Flagged", workspaceId } });
  ids.contact = contact.id;
  ids.tag = tag.id;

  const survey = async (name: string, visibility: "restricted" | "workspace") => {
    const created = await prisma.survey.create({
      data: { name, ownerId: ids.owner, slug: `${visibility}-slug`, visibility, workspaceId },
    });
    await prisma.response.create({
      data: {
        contactId: contact.id,
        data: {},
        finished: true,
        surveyId: created.id,
        tags: { create: { tagId: tag.id } },
      },
    });
    await prisma.display.create({ data: { contactId: contact.id, surveyId: created.id } });
    return created.id;
  };
  ids.visibleSurvey = await survey("Visible", "workspace");
  ids.privateSurvey = await survey("Restricted", "restricted");

  await prisma.surveyUserCollaborator.create({
    data: {
      permission: "read",
      surveyId: ids.privateSurvey,
      userId: ids.collaborator,
      workspaceId,
    },
  });

  await synchronizeAuthzedIntegrationFixture();
}, 120_000);

afterAll(async () => {
  await setMarker(false);
});

describe.each([false, true])("read paths enforce stored visibility with graph readiness %s", (ready) => {
  beforeAll(() => setMarker(ready));

  test("v1 and v2 management: an API key lists, counts and reaches workspace-visible surveys only", async () => {
    const where = getApiKeyVisibleSurveyWhere();

    expect(idsOf(await getV1Surveys([ids.workspace], 100, 0, where))).toEqual([ids.visibleSurvey]);
    expect(surveyIdsOf(await getResponsesByWorkspaceIds([ids.workspace], 100, 0, where))).toEqual([
      ids.visibleSurvey,
    ]);

    const v2 = await getV2Responses([ids.workspace], { limit: 50, skip: 0 } as never, API_KEY_SURVEY_ACTOR);
    if (!v2.ok) throw new Error("v2 responses read failed");
    expect(surveyIdsOf(v2.data.data)).toEqual([ids.visibleSurvey]);
    expect(v2.data.meta?.total).toBe(1);

    await expect(
      canApiKeyReachSurveyResource(ids.apiKey, "survey.read", { id: ids.visibleSurvey, type: "survey" })
    ).resolves.toBe(true);
    await expect(
      canApiKeyReachSurveyResource(ids.apiKey, "survey.read", { id: ids.privateSurvey, type: "survey" })
    ).resolves.toBe(false);
    const [privateResponse] = await prisma.response.findMany({ where: { surveyId: ids.privateSurvey } });
    await expect(
      canApiKeyReachSurveyResource(ids.apiKey, "response.read", { id: privateResponse.id, type: "response" })
    ).resolves.toBe(false);
  });

  test.each([
    ["owner", () => ids.owner, true, true],
    ["organization manager", () => ids.manager, true, true],
    // Without a ready graph `can()` can't tell who collaborates, so the lists leave them out too.
    ["collaborator", () => ids.collaborator, ready, false],
    ["read member", () => ids.member, false, false],
  ] as const)(
    "pickers, slugs, contact activity and counts, and tag counts for the %s",
    async (_label, userId, seesPrivate, writesPrivate) => {
      const where = await getUserVisibleSurveyWhere(userId(), ids.organization);
      const expected = seesPrivate ? bothSurveys() : [ids.visibleSurvey];

      expect(idsOf(await getSurveys(ids.workspace, where))).toEqual(expected);
      expect(idsOf(await getSurveysWithSlugsByOrganizationId(ids.organization, where))).toEqual(expected);
      // ENG-7962: the contact page's activity timeline, responses and displays, a page at a time.
      const activity = await getContactActivityPage({
        contactId: ids.contact,
        workspaceId: ids.workspace,
        visibleSurveyWhere: where,
        writableSurveyWhere: await getUserWritableSurveyWhere(userId(), ids.organization),
        order: "desc",
        after: null,
      });
      expect(surveyIdsOf(activity.responses)).toEqual(expected);
      expect(surveyIdsOf(activity.displays)).toEqual(expected);
      expect(activity.writableSurveyIds.toSorted()).toEqual(
        writesPrivate ? bothSurveys() : [ids.visibleSurvey]
      );
      // ENG-7961: the contact page loads only the surveys its activity references, still filtered by visibility.
      expect(idsOf(await getSurveysByIds(ids.workspace, bothSurveys(), where))).toEqual(expected);
      // ENG-7963: the contact page's counts skip a response or display on a survey the viewer can't see.
      expect(await getResponseCountByContactId(ids.contact, ids.workspace, where)).toBe(expected.length);
      expect(await getDisplayCountByContactId(ids.contact, ids.workspace, where)).toBe(expected.length);
      expect(await getTagsOnResponsesCount(ids.workspace, where)).toEqual([
        { count: expected.length, tagId: ids.tag },
      ]);
    }
  );
});

describe("getSurveysByIds (ENG-7961)", () => {
  test("leaves out an archived survey and a survey of another workspace even when its id is referenced", async () => {
    const where = await getUserVisibleSurveyWhere(ids.owner, ids.organization);
    const archived = await prisma.survey.create({
      data: {
        archivedAt: new Date(),
        name: "Archived",
        ownerId: ids.owner,
        visibility: "workspace",
        workspaceId: ids.workspace,
      },
    });
    const { workspaceId: otherWorkspaceId } = await createWorkspaceWithContactDirectory(
      ids.organization,
      "Read Paths Other"
    );
    const foreign = await prisma.survey.create({
      data: { name: "Foreign", ownerId: ids.owner, visibility: "workspace", workspaceId: otherWorkspaceId },
    });

    try {
      expect(
        idsOf(await getSurveysByIds(ids.workspace, [ids.visibleSurvey, archived.id, foreign.id], where))
      ).toEqual([ids.visibleSurvey]);
    } finally {
      await prisma.survey.deleteMany({ where: { id: { in: [archived.id, foreign.id] } } });
    }
  });
});
