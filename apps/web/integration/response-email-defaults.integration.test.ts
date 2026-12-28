import { beforeEach, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import {
  getNotificationSettingsView,
  updateNotificationSetting,
} from "@/app/(app)/workspaces/[workspaceId]/settings/account/notifications/lib/notification-settings";
import { createOrganizationOperation } from "@/app/api/internal/organizations/lib/operations";
import { createWorkspaceWithContactDirectory } from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";
import { createSurvey } from "@/lib/survey/service";
import { type TSurveyWriteTransaction, runInSurveyWriteTransaction } from "@/lib/survey/write-transaction";
import { createUser } from "@/modules/api/v2/organizations/[organizationId]/users/lib/users";

beforeEach(resetDb);

const expectResponseAlertsAfterOptIn = async (
  userId: string,
  organizationId: string,
  workspaceId: string
) => {
  const create = (name: string, transaction?: TSurveyWriteTransaction) =>
    createSurvey(
      workspaceId,
      {
        name,
        type: "link",
        createdBy: userId,
        blocks: [
          {
            id: "clbk1234567890123456789099",
            name: "Feedback",
            elements: [
              {
                id: "improve",
                type: TSurveyElementTypeEnum.OpenText,
                headline: { default: "What should we improve?" },
                required: true,
                inputType: "text",
                charLimit: { enabled: false },
              },
            ],
          },
        ],
      },
      {
        creationFacts: { ownerId: userId, visibility: "workspace" },
        targetingActor: { enforced: true, kind: "user", userId, isOrganizationAdmin: true },
        importDraft: !!transaction,
        transaction,
      }
    );

  const first = await create("Before opt-in");
  // Imports defer subscription until the enclosing transaction commits.
  const imported = await runInSurveyWriteTransaction((tx) => create("Imported", tx));
  const settings = async () => (await getNotificationSettingsView(userId))?.settings;
  expect(await settings()).toMatchObject({
    unsubscribedOrganizationIds: expect.arrayContaining([organizationId]),
    alert: { [first.id]: false, [imported.id]: false },
  });

  await updateNotificationSetting(userId, { type: "organizationEmails", organizationId, subscribed: true });
  const next = await create("After opt-in");
  expect((await settings())?.alert).toMatchObject({
    [first.id]: false,
    [imported.id]: false,
    [next.id]: true,
  });

  // Opening both email links in separate tabs must leave both switches off.
  await Promise.all([
    updateNotificationSetting(userId, { type: "alert", surveyId: next.id, enabled: false }),
    updateNotificationSetting(userId, { type: "organizationEmails", organizationId, subscribed: false }),
  ]);
  expect(await settings()).toMatchObject({
    alert: { [next.id]: false },
    unsubscribedOrganizationIds: expect.arrayContaining([organizationId]),
  });
};

test("a v2 user gets response alerts for new surveys only after opting in", async () => {
  const { id } = await prisma.organization.create({ data: { name: "Feedback" } });
  const { workspaceId } = await createWorkspaceWithContactDirectory(id);
  const result = await createUser({ name: "Creator", email: "creator@example.com", role: "owner" }, id);
  if (!result.ok) throw new Error(result.error.type);
  expect(result.data).not.toHaveProperty("notificationSettings");
  await expectResponseAlertsAfterOptIn(result.data.id, id, workspaceId);
});

test("a setup owner gets response alerts for new surveys only after opting in", async () => {
  const { id } = await prisma.user.create({
    data: {
      name: "Owner",
      email: "owner@example.com",
      notificationSettings: {
        alert: { previousSurvey: true },
        unsubscribedOrganizationIds: ["previous", "previous"],
      },
    },
  });
  const response = await createOrganizationOperation({
    authentication: { user: { id }, expires: "2099-01-01" },
    requestId: "setup",
    body: { name: "Feedback", flow: "setup" },
  });
  expect(response.status).toBe(201);
  const workspace = await prisma.workspace.findFirstOrThrow({
    where: { organization: { memberships: { some: { userId: id, role: "owner", accepted: true } } } },
    select: { id: true, organizationId: true },
  });
  const owner = await prisma.user.findUniqueOrThrow({
    where: { id },
    select: { notificationSettings: true },
  });
  expect(owner.notificationSettings).toEqual({
    alert: { previousSurvey: true },
    unsubscribedOrganizationIds: ["previous", workspace.organizationId],
  });
  await expectResponseAlertsAfterOptIn(id, workspace.organizationId, workspace.id);
});

test("a failed owner settings write leaves the first organization available for setup", async () => {
  // An owner deactivated before the settings write no longer qualifies for the lock.
  const { id } = await prisma.user.create({
    data: { name: "Owner", email: "inactive@example.com", isActive: false },
  });
  await expect(
    createOrganizationOperation({
      authentication: { user: { id }, expires: "2099-01-01" },
      requestId: "setup",
      body: { name: "Feedback", flow: "setup" },
    })
  ).rejects.toThrow(ResourceNotFoundError);
  expect(await prisma.organization.count()).toBe(0);
  expect(await prisma.membership.count({ where: { userId: id } })).toBe(0);
});
