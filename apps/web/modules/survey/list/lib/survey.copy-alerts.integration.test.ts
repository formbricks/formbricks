import { beforeEach, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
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

test.each(["Duplicate", "Copy to another workspace"])(
  "%s subscribes only the opted-in copier",
  async (action) => {
    const { id: organizationId } = await prisma.organization.create({ data: { name: "Surveys" } });
    const workspace = (name: string) => prisma.workspace.create({ data: { name, organizationId } });
    const source = await workspace("Source");
    const target = action === "Duplicate" ? source : await workspace("Destination");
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

    const copy = () => copySurveyToOtherWorkspace(source.id, survey.id, target.id, copier.id);
    const subscribed = await copy();
    await updateNotificationSetting(copier.id, {
      type: "organizationEmails",
      organizationId,
      subscribed: false,
    });
    const unsubscribed = await copy();

    const alerts = async (userId: string) => (await getNotificationSettingsView(userId))?.settings.alert;
    expect(await alerts(copier.id)).toMatchObject({ [subscribed.id]: true, [unsubscribed.id]: false });
    expect(await alerts(author.id)).toMatchObject({ [subscribed.id]: false, [unsubscribed.id]: false });
  }
);
