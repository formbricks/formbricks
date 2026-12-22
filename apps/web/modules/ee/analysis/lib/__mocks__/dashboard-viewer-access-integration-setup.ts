import { beforeAll, beforeEach, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { resetCubeFake } from "@/integration/cube-fake";
import { createTestDashboard, createTestWidget } from "@/integration/dashboard-rows";
import { type TDashboardsFixture, seedDashboardsFixture, sessionOf } from "@/integration/dashboards-fixture";

/**
 * The Dashboard viewer (ADR-0025, ENG-6899 / ENG-6903) against real PostgreSQL and SpiceDB: what a viewer
 * may and may not reach, operation by operation. The role is the `organization#dashboard_viewer`
 * relation; SpiceDB grants it `workspace#dashboard_read` (and the dashboard-bound Feedback Dataset read)
 * on the workspaces its teams are granted, and denies it everything else.
 */

vi.mock("@cubejs-client/core", async (importOriginal) =>
  (await import("@/integration/cube-fake")).fakeCubeModule(await importOriginal())
);

const entitlement = vi.hoisted(() => ({ dashboards: true, viewerRole: true }));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsDashboardsEnabled: vi.fn(() => Promise.resolve(entitlement.dashboards)),
  getIsDashboardViewerRoleEnabled: vi.fn(() =>
    Promise.resolve(entitlement.viewerRole && entitlement.dashboards)
  ),
  // The dashboard-bound reads read Access Control and Dashboards themselves; `viewerRole` stands for
  // Access Control here.
  getAccessControlPermission: vi.fn(() => Promise.resolve(entitlement.viewerRole)),
  getIsFeedbackDirectoriesEnabled: vi.fn(() => Promise.resolve(true)),
}));

const FILTER_ID = "clfi000000000000000000001";

export let fixture: TDashboardsFixture;
export const ids = {
  contactDirectory: "",
  viewer: "",
  manageViewer: "",
  ungrantedViewer: "",
  foreignViewer: "",
  promoted: "",
  demoted: "",
  survey: "",
  response: "",
  chart: "",
  dashboard: "",
  emptyDashboardWorkspace: "",
  hiddenDashboard: "",
  widget: "",
};

export const ctx = (userId: string, instance = "/api/v3/test") => ({
  authentication: sessionOf(userId),
  requestId: "req",
  instance,
});

export const addViewer = async (
  label: string,
  organizationId: string,
  grants: Array<{ workspaceId: string; permission: "read" | "readWrite" | "manage" }>,
  role: "dashboard_viewer" | "member" = "dashboard_viewer"
) => {
  const user = await prisma.user.create({ data: { email: `${label}@viewer.test`, name: label } });
  await prisma.membership.create({ data: { accepted: true, organizationId, role, userId: user.id } });
  if (grants.length > 0) {
    const team = await prisma.team.create({ data: { name: `${label} team`, organizationId } });
    await prisma.teamUser.create({ data: { role: "contributor", teamId: team.id, userId: user.id } });
    for (const grant of grants) {
      await prisma.workspaceTeam.create({ data: { ...grant, teamId: team.id } });
    }
  }
  return user.id;
};

beforeAll(async () => {
  fixture = await seedDashboardsFixture();
  const foreignWorkspace = await prisma.workspace.findUniqueOrThrow({
    where: { id: fixture.foreignWorkspaceId },
    select: { organizationId: true },
  });
  const emptyWorkspace = await prisma.workspace.create({
    data: { name: "No dashboards", organizationId: fixture.organizationId },
  });
  ids.emptyDashboardWorkspace = emptyWorkspace.id;
  // The granted workspace's contact directory, whose contents follow workspace read (ADR 0096).
  const { contactDirectoryId } = await prisma.workspace.findUniqueOrThrow({
    where: { id: fixture.workspaceId },
    select: { contactDirectoryId: true },
  });
  if (!contactDirectoryId) throw new Error("The dashboards fixture's workspace has no contact directory");
  ids.contactDirectory = contactDirectoryId;

  ids.viewer = await addViewer("viewer", fixture.organizationId, [
    { workspaceId: fixture.workspaceId, permission: "read" },
    { workspaceId: emptyWorkspace.id, permission: "read" },
  ]);
  ids.manageViewer = await addViewer("manage-viewer", fixture.organizationId, [
    { workspaceId: fixture.workspaceId, permission: "manage" },
  ]);
  ids.ungrantedViewer = await addViewer("ungranted-viewer", fixture.organizationId, []);
  // A viewer of another organization whose team is granted that organization's workspace only.
  ids.foreignViewer = await addViewer("foreign-viewer", foreignWorkspace.organizationId, [
    { workspaceId: fixture.foreignWorkspaceId, permission: "read" },
  ]);
  ids.promoted = await addViewer("promoted", fixture.organizationId, [
    { workspaceId: fixture.workspaceId, permission: "read" },
  ]);
  ids.demoted = await addViewer(
    "demoted",
    fixture.organizationId,
    [{ workspaceId: fixture.workspaceId, permission: "read" }],
    "member"
  );

  ids.survey = (
    await prisma.survey.create({
      data: { name: "Survey", ownerId: fixture.users.owner, workspaceId: fixture.workspaceId },
    })
  ).id;
  ids.response = (
    await prisma.response.create({ data: { data: {}, finished: true, surveyId: ids.survey } })
  ).id;
  await prisma.contact.create({ data: { workspaceId: fixture.workspaceId } });

  ids.chart = (
    await prisma.chart.create({
      data: {
        name: "Responses",
        type: "bar",
        workspaceId: fixture.workspaceId,
        feedbackDirectoryId: fixture.datasetId,
        query: { measures: ["FeedbackRecords.count"] },
        config: {},
      },
    })
  ).id;
  const dashboard = await createTestDashboard({
    data: {
      name: "Visit NPS",
      workspaceId: fixture.workspaceId,
      createdBy: fixture.users.owner,
      // Locked by an editor: applies to every read, the viewer's included.
      filters: [
        {
          id: FILTER_ID,
          field: "FeedbackRecords.sourceName",
          operator: "equals",
          label: "Source",
          values: ["Web"],
        },
      ],
    },
  });
  ids.dashboard = dashboard.id;
  ids.widget = (
    await createTestWidget({
      data: { dashboardId: dashboard.id, chartId: ids.chart, layout: { x: 0, y: 0, w: 4, h: 3 }, order: 0 },
    })
  ).id;
  ids.hiddenDashboard = (
    await createTestDashboard({
      data: { name: "Hidden", workspaceId: fixture.otherWorkspaceId, createdBy: fixture.users.owner },
    })
  ).id;

  await synchronizeAuthzedIntegrationFixture();
}, 120_000);

beforeEach(() => {
  resetCubeFake();
  entitlement.dashboards = true;
  entitlement.viewerRole = true;
});

export { entitlement };
