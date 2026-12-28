import { beforeEach, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { ResourceNotFoundError } from "@formbricks/types/errors";
import {
  getNotificationSettingsView,
  updateNotificationSetting,
} from "@/app/(app)/workspaces/[workspaceId]/settings/account/notifications/lib/notification-settings";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetDb } from "@/integration/reset-db";
import { copySurveyToOtherWorkspace } from "./survey";

// The copy's name suffix normally comes from the request locale.
vi.mock("@/lingodotdev/server", () => ({ getTranslate: () => Promise.resolve((key: string) => key) }));

beforeEach(resetDb);

const seed = async (action: string) => {
  const { id: organizationId } = await prisma.organization.create({ data: { name: "Surveys" } });
  const workspace = (name: string) => prisma.workspace.create({ data: { name, organizationId } });
  const source = await workspace("Source");
  const targets =
    action === "Duplicate" ? [source] : await Promise.all([workspace("East"), workspace("West")]);
  const owner = (name: string) =>
    prisma.user.create({
      data: {
        name,
        email: `${name}@example.com`,
        notificationSettings: { alert: {}, unsubscribedOrganizationIds: [] },
        memberships: { create: { organizationId, role: "owner", accepted: true } },
      },
    });
  const [copier, author] = await Promise.all([owner("copier"), owner("author")]);
  const survey = await prisma.survey.create({
    data: {
      name: "Feedback",
      type: "link",
      workspaceId: source.id,
      createdBy: author.id,
      ownerId: author.id,
    },
  });
  await synchronizeAuthzedIntegrationFixture();

  return { organizationId, source, targets, copier, author, survey };
};

test.each(["Duplicate", "Copy to another workspace"])(
  "%s subscribes only the opted-in copier",
  async (action) => {
    const { organizationId, source, targets, copier, author, survey } = await seed(action);
    // The Copy dialog sends one request per selected workspace in parallel.
    const copy = () =>
      Promise.all(
        targets.map((target) => copySurveyToOtherWorkspace(source.id, survey.id, target.id, copier.id))
      );
    const subscribed = await copy();
    await updateNotificationSetting(copier.id, {
      type: "organizationEmails",
      organizationId,
      subscribed: false,
    });
    const unsubscribed = await copy();

    const alerts = async (userId: string) => (await getNotificationSettingsView(userId))?.settings.alert;
    const [copierAlerts, authorAlerts] = await Promise.all([alerts(copier.id), alerts(author.id)]);
    for (const { id } of subscribed) {
      expect(copierAlerts?.[id]).toBe(true);
      expect(authorAlerts?.[id]).toBe(false);
    }
    for (const { id } of unsubscribed) {
      expect(copierAlerts?.[id]).toBe(false);
      expect(authorAlerts?.[id]).toBe(false);
    }
  }
);

test("rolls back the duplicate if the copier was deactivated before subscription", async () => {
  const { source, copier, survey } = await seed("Duplicate");
  await prisma.user.update({ where: { id: copier.id }, data: { isActive: false } });

  await expect(copySurveyToOtherWorkspace(source.id, survey.id, source.id, copier.id)).rejects.toThrow(
    new ResourceNotFoundError("User", copier.id)
  );
  expect(await prisma.survey.count({ where: { workspaceId: source.id } })).toBe(1);
});
