import {
  ORGANIZATION_ID,
  findMismatchedParentEdges,
  findMissingSourceRefs,
  prisma,
  readOrganizationSource,
  readSurveyIdPage,
  readSurveySource,
  readWorkspaceSource,
} from "./__mocks__/backfill-source-fixtures";
import { mockedPrisma } from "@/lib/__mocks__/mocked-prisma";
import { beforeEach, describe, expect, test } from "vitest";
import type { TSurveyProjectionRow } from "./survey-relationships";

describe("brand kit sources (ADR-0068)", () => {
  test("an organization's expected graph holds its kits, their selected workspaces and the all-workspaces marker", async () => {
    mockedPrisma(prisma).brandKit.findMany.mockResolvedValue([
      { availability: "all", id: "kit-all", organizationId: ORGANIZATION_ID, workspaces: [] },
      {
        availability: "workspaces",
        id: "kit-some",
        organizationId: ORGANIZATION_ID,
        workspaces: [
          { workspace: { organizationId: ORGANIZATION_ID }, workspaceId: "ws-1" },
          { workspace: { organizationId: "org-foreign" }, workspaceId: "ws-foreign" },
        ],
      },
    ]);

    const source = await readOrganizationSource(ORGANIZATION_ID);

    expect(prisma.brandKit.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { organizationId: ORGANIZATION_ID } })
    );
    expect(source.brandKitIds).toEqual(["kit-all", "kit-some"]);
    const kit = (id: string, relation: string, objectType: string, objectId: string) => ({
      relation,
      resource: { objectId: id, objectType: "brand_kit" },
      subject: { objectId, objectType },
    });
    expect(
      source.expectedRelationships.filter(({ resource }) => resource.objectType === "brand_kit")
    ).toEqual([
      kit("kit-all", "organization", "organization", ORGANIZATION_ID),
      kit("kit-all", "all_workspaces", "brand_kit", "kit-all"),
      kit("kit-some", "organization", "organization", ORGANIZATION_ID),
      kit("kit-some", "workspace", "workspace", "ws-1"),
    ]);
  });
});

describe("dashboard sources (ADR-0060)", () => {
  const dashboardRow = (overrides: Record<string, unknown> = {}) => ({
    id: "dash-1",
    teamLimits: [
      { team: { organizationId: ORGANIZATION_ID }, teamId: "team-granted" },
      { team: { organizationId: ORGANIZATION_ID }, teamId: "team-ungranted" },
      { team: { organizationId: "org-foreign" }, teamId: "team-foreign" },
    ],
    workspace: { organizationId: ORGANIZATION_ID },
    workspaceId: "ws-1",
    ...overrides,
  });

  const edge = (resourceType: string, resourceId: string, relation: string, type: string, id: string) => ({
    relation,
    resource: { objectId: resourceId, objectType: resourceType },
    subject: { objectId: id, objectType: type },
  });

  beforeEach(() => {
    mockedPrisma(prisma).dashboard.findMany.mockResolvedValue([dashboardRow()]);
    mockedPrisma(prisma).dashboardPage.findMany.mockResolvedValue([
      {
        dashboard: { workspace: { organizationId: ORGANIZATION_ID } },
        dashboardId: "dash-1",
        id: "page-open",
        teamLimits: [],
      },
      {
        dashboard: { workspace: { organizationId: ORGANIZATION_ID } },
        dashboardId: "dash-1",
        id: "page-limited",
        teamLimits: [
          { team: { organizationId: ORGANIZATION_ID }, teamId: "team-granted" },
          { team: { organizationId: "org-foreign" }, teamId: "team-foreign" },
        ],
      },
    ]);
    // Only the granted team's selection survives: the ungranted one holds no `WorkspaceTeam`, and the
    // foreign team never counts. The grant read is asked for exactly the selected pairs.
    mockedPrisma(prisma).workspaceTeam.findMany.mockImplementation((args) =>
      Promise.resolve(args.where?.OR ? [{ teamId: "team-granted", workspaceId: "ws-1" }] : [])
    );
  });

  test("an organization's expected graph holds its dashboards, pages and limited-team markers", async () => {
    mockedPrisma(prisma).team.findMany.mockImplementation((args) =>
      Promise.resolve(
        args.where?.dashboardLimited
          ? [{ id: "team-granted" }]
          : [
              { id: "team-granted", organizationId: ORGANIZATION_ID },
              { id: "team-open", organizationId: ORGANIZATION_ID },
            ]
      )
    );

    const source = await readOrganizationSource(ORGANIZATION_ID);

    expect(prisma.dashboard.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workspace: { organizationId: ORGANIZATION_ID } } })
    );
    expect(prisma.dashboardPage.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { dashboard: { workspace: { organizationId: ORGANIZATION_ID } } } })
    );
    expect(source.dashboardIds).toEqual(["dash-1"]);
    expect(source.dashboardPageIds).toEqual(["page-open", "page-limited"]);
    const dashboardEdges = source.expectedRelationships.filter(
      ({ resource }) => resource.objectType === "dashboard" || resource.objectType === "dashboard_page"
    );
    expect(dashboardEdges).toEqual([
      edge("dashboard", "dash-1", "workspace", "workspace", "ws-1"),
      edge("dashboard", "dash-1", "selected_by_team", "team", "team-granted"),
      edge("dashboard_page", "page-open", "dashboard", "dashboard", "dash-1"),
      edge("dashboard_page", "page-open", "open_on", "dashboard", "dash-1"),
      edge("dashboard_page", "page-limited", "dashboard", "dashboard", "dash-1"),
      edge("dashboard_page", "page-limited", "limited_team", "team", "team-granted"),
    ]);
    expect(source.expectedRelationships).toContainEqual(
      edge("team", "team-granted", "dashboard_limited", "team", "team-granted")
    );
    expect(source.expectedRelationships).not.toContainEqual(
      edge("team", "team-open", "dashboard_limited", "team", "team-open")
    );
  });

  test("a workspace's repair scope covers its dashboards and pages", async () => {
    mockedPrisma(prisma).workspace.findUnique.mockResolvedValue({ organizationId: ORGANIZATION_ID });

    const source = await readWorkspaceSource("ws-1");

    expect(prisma.dashboard.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { workspaceId: "ws-1" } })
    );
    expect(source.dashboardIds).toEqual(["dash-1"]);
    expect(source.dashboardPageIds).toEqual(["page-open", "page-limited"]);
    expect(source.expectedRelationships).toContainEqual(
      edge("dashboard", "dash-1", "selected_by_team", "team", "team-granted")
    );
    expect(source.expectedRelationships).not.toContainEqual(
      edge("dashboard", "dash-1", "selected_by_team", "team", "team-ungranted")
    );
  });

  test("reports a dashboard or page attached to a parent PostgreSQL contradicts", async () => {
    mockedPrisma(prisma).dashboard.findMany.mockResolvedValue([{ id: "dash-1", workspaceId: "ws-1" }]);
    mockedPrisma(prisma).dashboardPage.findMany.mockResolvedValue([{ dashboardId: "dash-1", id: "page-1" }]);

    const edges = [
      { childId: "dash-1", childType: "dashboard", relation: "workspace", workspaceId: "ws-1" },
      { childId: "dash-1", childType: "dashboard", relation: "workspace", workspaceId: "ws-foreign" },
      { childId: "page-1", childType: "dashboard_page", dashboardId: "dash-1", relation: "dashboard" },
      { childId: "page-1", childType: "dashboard_page", dashboardId: "dash-2", relation: "open_on" },
    ] as const;

    await expect(findMismatchedParentEdges(edges)).resolves.toEqual([edges[1], edges[3]]);
  });

  test("names dashboards and pages PostgreSQL no longer holds", async () => {
    mockedPrisma(prisma).dashboard.findMany.mockResolvedValue([{ id: "dash-1" }]);
    mockedPrisma(prisma).dashboardPage.findMany.mockResolvedValue([{ id: "page-1" }]);

    await expect(
      findMissingSourceRefs([
        { dashboardId: "dash-1", kind: "dashboard" },
        { dashboardId: "dash-gone", kind: "dashboard" },
        { kind: "dashboardPage", pageId: "page-1" },
        { kind: "dashboardPage", pageId: "page-gone" },
      ])
    ).resolves.toEqual([
      { dashboardId: "dash-gone", kind: "dashboard" },
      { kind: "dashboardPage", pageId: "page-gone" },
    ]);
  });

  // ADR-0068: a kit's organization edge names the organization that owns it, or it is reported.
  test("reports a brand kit attached to an organization that does not own it", async () => {
    mockedPrisma(prisma).brandKit.findMany.mockResolvedValue([
      { id: "kit-1", organizationId: ORGANIZATION_ID },
    ]);

    const edges = [
      { childId: "kit-1", childType: "brand_kit", organizationId: ORGANIZATION_ID, relation: "organization" },
      { childId: "kit-1", childType: "brand_kit", organizationId: "other-org", relation: "organization" },
    ] as const;

    await expect(findMismatchedParentEdges(edges)).resolves.toEqual([edges[1]]);
  });

  test("names brand kits PostgreSQL no longer holds", async () => {
    mockedPrisma(prisma).brandKit.findMany.mockResolvedValue([{ id: "kit-1" }]);

    await expect(
      findMissingSourceRefs([
        { brandKitId: "kit-1", kind: "brandKit" },
        { brandKitId: "kit-gone", kind: "brandKit" },
      ])
    ).resolves.toEqual([{ brandKitId: "kit-gone", kind: "brandKit" }]);
  });
});

describe("survey sources (ENG-3282)", () => {
  const surveyRow = (id: string, overrides: Partial<TSurveyProjectionRow> = {}): TSurveyProjectionRow => ({
    id,
    ownerId: "user-1",
    teamCollaborators: [],
    userCollaborators: [],
    visibility: "restricted",
    visibilityVersion: 0,
    workspaceId: "ws-1",
    ...overrides,
  });

  test("pages survey ids by keyset", async () => {
    mockedPrisma(prisma).survey.findMany.mockResolvedValue([{ id: "s-2" }, { id: "s-3" }]);

    await expect(readSurveyIdPage({ afterSurveyId: "s-1", limit: 2 })).resolves.toEqual(["s-2", "s-3"]);
    expect(prisma.survey.findMany).toHaveBeenCalledWith({
      where: { id: { gt: "s-1" } },
      select: { id: true },
      orderBy: { id: "asc" },
      take: 2,
    });
  });

  test("derives the expected edges with the projector's own function, for rows that still exist", async () => {
    mockedPrisma(prisma).survey.findMany.mockResolvedValue([surveyRow("s-1")]);

    await expect(readSurveySource(["s-1", "s-gone"])).resolves.toEqual({
      expectedRelationships: [
        {
          relation: "workspace",
          resource: { objectId: "s-1", objectType: "survey" },
          subject: { objectId: "ws-1", objectType: "workspace" },
        },
        {
          relation: "owner",
          resource: { objectId: "s-1", objectType: "survey" },
          subject: { objectId: "user-1", objectType: "user" },
        },
        {
          relation: "private_owner",
          resource: { objectId: "s-1", objectType: "survey" },
          subject: { objectId: "user-1", objectType: "user" },
        },
      ],
      surveyIds: ["s-1"],
    });
  });

  test("includes a workspace's surveys in its repair scope", async () => {
    mockedPrisma(prisma).workspace.findUnique.mockResolvedValue({ organizationId: ORGANIZATION_ID });
    mockedPrisma(prisma).survey.findMany.mockResolvedValue([surveyRow("s-1", { visibility: "workspace" })]);

    const source = await readWorkspaceSource("ws-1");

    expect(source.surveyIds).toEqual(["s-1"]);
    expect(source.expectedRelationships).toEqual(
      expect.arrayContaining([expect.objectContaining({ relation: "shared_workspace" })])
    );
  });

  test("reports a survey edge that names a workspace other than the survey's own", async () => {
    mockedPrisma(prisma).survey.findMany.mockResolvedValue([{ id: "s-1", workspaceId: "ws-1" }]);

    await expect(
      findMismatchedParentEdges([
        { childId: "s-1", childType: "survey", relation: "workspace", workspaceId: "ws-1" },
        { childId: "s-1", childType: "survey", relation: "shared_workspace", workspaceId: "ws-foreign" },
      ])
    ).resolves.toEqual([
      { childId: "s-1", childType: "survey", relation: "shared_workspace", workspaceId: "ws-foreign" },
    ]);
  });

  test("names a survey with no row as missing", async () => {
    mockedPrisma(prisma).survey.findMany.mockResolvedValue([{ id: "s-1" }]);

    await expect(
      findMissingSourceRefs([
        { kind: "survey", surveyId: "s-1" },
        { kind: "survey", surveyId: "s-gone" },
      ])
    ).resolves.toEqual([{ kind: "survey", surveyId: "s-gone" }]);
  });
});

describe("MCP grant selections (ENG-7153)", () => {
  test("an organization's expected graph holds its grant selections, and only those of the matching mode", async () => {
    mockedPrisma(prisma).mcpGrantOrganization.findMany.mockResolvedValue([{ grantId: "grant-org" }]);
    mockedPrisma(prisma).mcpGrantWorkspace.findMany.mockResolvedValue([
      { grantId: "grant-ws", workspaceId: "ws-1" },
    ]);

    const source = await readOrganizationSource(ORGANIZATION_ID);

    expect(prisma.mcpGrantOrganization.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: ORGANIZATION_ID, grant: { access: "organizations" } },
      })
    );
    expect(prisma.mcpGrantWorkspace.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspace: { organizationId: ORGANIZATION_ID }, grant: { access: "workspaces" } },
      })
    );
    expect(source.mcpGrantSelections).toEqual([
      { grantId: "grant-org", resourceId: ORGANIZATION_ID, resourceType: "organization" },
      { grantId: "grant-ws", resourceId: "ws-1", resourceType: "workspace" },
    ]);
    expect(source.expectedRelationships).toEqual(
      expect.arrayContaining([
        {
          relation: "mcp_grant",
          resource: { objectId: ORGANIZATION_ID, objectType: "organization" },
          subject: { objectId: "grant-org", objectType: "mcp_grant" },
        },
        {
          relation: "mcp_grant",
          resource: { objectId: "ws-1", objectType: "workspace" },
          subject: { objectId: "grant-ws", objectType: "mcp_grant" },
        },
      ])
    );
  });

  test("a selection row whose grant no longer selects that kind is missing", async () => {
    mockedPrisma(prisma).mcpGrantWorkspace.findMany.mockResolvedValue([]);

    const missing = await findMissingSourceRefs([
      { grantId: "grant-1", kind: "mcpGrantSelection", resourceId: "ws-1", resourceType: "workspace" },
    ]);

    expect(prisma.mcpGrantWorkspace.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { grant: { access: "workspaces" }, OR: [{ grantId: "grant-1", workspaceId: "ws-1" }] },
      })
    );
    expect(missing).toHaveLength(1);
  });
});
