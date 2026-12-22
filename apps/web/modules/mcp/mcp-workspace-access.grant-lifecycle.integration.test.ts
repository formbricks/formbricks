import {
  BLOCKS,
  READS,
  READ_ALL,
  type TSetup,
  editAsOpened,
  expectNotFound,
  listedWorkspaceIds,
  session,
  setAccess,
  setUp,
} from "./__mocks__/mcp-workspace-access-integration-setup";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { GET as listGrants } from "@/app/api/internal/mcp-grants/route";
import { listV3DashboardFilterFields } from "@/app/api/v3/dashboards/lib/filter-fields-operations";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { sessionOf } from "@/integration/dashboards-fixture";
import { type TMcpToolCallOutcome, callMcpTool, toolText } from "@/integration/mcp-client";
import { waitForBlockOn } from "@/integration/postgres-locks";
import { reconcileMcpGrantRelationships } from "@/lib/authzed/mcp-grant";
import { auth } from "@/modules/auth/lib/auth";
import { getIsContactsEnabled } from "@/modules/ee/license-check/lib/utils";
import { readMcpGrantReadableWorkspaceIds } from "./access-options";
import type { TMcpGrantAccessSelection, TMcpGrantPermissions } from "./grant";
import { getMcpGrant, lockMcpGrant, narrowMcpGrantAccess, writeMcpGrant } from "./grant-store";

describe("organization & workspace access on MCP calls", () => {
  let setup: TSetup;
  beforeEach(async () => {
    setup = await setUp();
  }, 120_000);

  // Only what `can()` or a list lookup denied because of the grant's reach becomes not found. Every other
  // answer of an in-grant call reaches the agent exactly as the operation gave it.
  describe("answers of an in-grant call pass through unchanged", () => {
    const WRITE_SURVEYS: TMcpGrantPermissions = { ...READ_ALL, surveys: "write" };

    const answered = (outcome: TMcpToolCallOutcome) =>
      (JSON.parse(toolText(outcome)) as { error: { status: number; code?: string; detail: string } }).error;

    test("the 428 asking to confirm a change to a survey with responses", async () => {
      await setAccess(
        setup,
        { access: "workspaces", workspaceIds: [setup.inside.workspaceId] },
        WRITE_SURVEYS
      );
      await prisma.survey.update({ where: { id: setup.inside.surveyId }, data: { status: "inProgress" } });

      const outcome = await callMcpTool({ accessToken: setup.accessToken }, "patch_survey", {
        surveyId: setup.inside.surveyId,
        data: { name: "Renamed" },
      });

      expect(outcome.result?.isError, toolText(outcome)).toBe(true);
      expect(answered(outcome)).toMatchObject({ status: 428 });
      expect(answered(outcome).detail).toContain("Pass confirm: true after the user agrees.");
    });

    test("the plan refusal of contact targeting", async () => {
      await setAccess(
        setup,
        { access: "workspaces", workspaceIds: [setup.inside.workspaceId] },
        WRITE_SURVEYS
      );
      const appSurvey = await prisma.survey.create({
        data: {
          name: "App survey",
          type: "app",
          workspaceId: setup.inside.workspaceId,
          blocks: BLOCKS as never,
        },
      });
      await synchronizeAuthzedIntegrationFixture();
      vi.mocked(getIsContactsEnabled).mockResolvedValue(false);
      try {
        const outcome = await callMcpTool({ accessToken: setup.accessToken }, "patch_survey", {
          surveyId: appSurvey.id,
          data: {
            targeting: {
              filters: [
                {
                  id: "f1",
                  connector: null,
                  resource: {
                    id: "r1",
                    root: { type: "attribute", contactAttributeKey: "plan" },
                    qualifier: { operator: "equals" },
                    value: "pro",
                  },
                },
              ],
            },
          },
        });

        expect(outcome.result?.isError, toolText(outcome)).toBe(true);
        expect(answered(outcome)).toMatchObject({ status: 403, code: "forbidden" });
        expect(answered(outcome).detail).toContain("Contact targeting (segments) is not enabled");
      } finally {
        vi.mocked(getIsContactsEnabled).mockResolvedValue(true);
      }
    });

    test("a refusal by the user's own role in a workspace the grant reaches", async () => {
      await setAccess(setup, { access: "organizations", organizationIds: [setup.acmeId] }, WRITE_SURVEYS);
      // Down to a member who only reads "In", through a team.
      await prisma.membership.update({
        where: { userId_organizationId: { userId: setup.userId, organizationId: setup.acmeId } },
        data: { role: "member" },
      });
      const team = await prisma.team.create({ data: { name: "Readers", organizationId: setup.acmeId } });
      await prisma.teamUser.create({ data: { role: "contributor", teamId: team.id, userId: setup.userId } });
      await prisma.workspaceTeam.create({
        data: { permission: "read", teamId: team.id, workspaceId: setup.inside.workspaceId },
      });
      await synchronizeAuthzedIntegrationFixture();

      const outcome = await callMcpTool({ accessToken: setup.accessToken }, "patch_survey", {
        surveyId: setup.inside.surveyId,
        data: { name: "Renamed" },
      });

      expect(outcome.result?.isError, toolText(outcome)).toBe(true);
      expect(answered(outcome)).toMatchObject({ status: 403, code: "forbidden" });
      // Still not found outside the grant, whatever the role there.
      expectNotFound(
        await callMcpTool({ accessToken: setup.accessToken }, "patch_survey", {
          surveyId: setup.elsewhere.surveyId,
          data: { name: "Renamed" },
        })
      );
    });
  });

  // A dashboard-bound read decision is kept 30 seconds per user. The user's own REST read, or a client
  // with All access, must not hand a narrowed client the allow it doesn't have.
  test("a dashboard read the user made over REST doesn't reach a client the grant keeps out", async () => {
    await setAccess(setup, { access: "workspaces", workspaceIds: [setup.inside.workspaceId] });
    const readFilterFields = () =>
      callMcpTool({ accessToken: setup.accessToken }, "list_dashboard_filter_fields", {
        dashboardId: setup.outside.dashboardId,
      });

    expectNotFound(await readFilterFields());

    const rest = await listV3DashboardFilterFields({
      dashboardId: setup.outside.dashboardId,
      authentication: sessionOf(setup.userId),
      requestId: "req_rest",
      instance: "/api/v3",
    });
    expect(rest.status).toBe(200);

    expectNotFound(await readFilterFields());
  });

  test("a grant whose workspaces were deleted stays, reaches nothing, and every call is not found", async () => {
    await setAccess(setup, { access: "workspaces", workspaceIds: [setup.outside.workspaceId] });

    await prisma.workspace.delete({ where: { id: setup.outside.workspaceId } });
    await synchronizeAuthzedIntegrationFixture();

    expect(await getMcpGrant(setup.userId, setup.clientId)).toMatchObject({
      access: "workspaces",
      workspaceIds: [],
    });
    for (const [tool, args] of READS) {
      expectNotFound(await callMcpTool({ accessToken: setup.accessToken }, tool, args(setup.inside)));
    }
    expect(await listedWorkspaceIds(setup)).toEqual([]);
  }, 120_000);

  test("a deleted organization drops its selection and its relationships", async () => {
    await setAccess(setup, { access: "organizations", organizationIds: [setup.globexId] });

    await prisma.organization.delete({ where: { id: setup.globexId } });
    // Converges only if no relationship of the deleted organization's grant selection is left behind.
    await synchronizeAuthzedIntegrationFixture();

    expect(await getMcpGrant(setup.userId, setup.clientId)).toMatchObject({
      access: "organizations",
      organizationIds: [],
    });
    expect(await listedWorkspaceIds(setup)).toEqual([]);
  });

  test("Revoke deletes the grant and its relationships", async () => {
    await setAccess(setup, { access: "workspaces", workspaceIds: [setup.inside.workspaceId] });
    const consent = await prisma.oauthConsent.findFirstOrThrow({
      where: { userId: setup.userId, clientId: setup.clientId },
    });

    await auth.api.deleteOAuthConsent({
      body: { id: consent.id },
      headers: new Headers({ cookie: setup.cookie }),
    });

    expect(await getMcpGrant(setup.userId, setup.clientId)).toBeNull();
    // Converges only once the grant's relationships are gone from SpiceDB too.
    await synchronizeAuthzedIntegrationFixture();
  });

  test("a grant holding only Creatives can still list the workspaces it reaches", async () => {
    await setAccess(
      setup,
      { access: "workspaces", workspaceIds: [setup.inside.workspaceId] },
      { creatives: "read" }
    );

    expect(await listedWorkspaceIds(setup)).toEqual([setup.inside.workspaceId]);
  });

  test("Edit refuses an organization or workspace the user can't pick, and keeps the grant as it was", async () => {
    await setAccess(setup, { access: "workspaces", workspaceIds: [setup.inside.workspaceId] });
    const stranger = await prisma.organization.create({ data: { name: "Stranger" } });
    const strangerWorkspace = await prisma.workspace.create({
      data: { name: "Not mine", organizationId: stranger.id },
    });

    for (const access of [
      { access: "organizations", organizationIds: [setup.acmeId, stranger.id] },
      { access: "workspaces", workspaceIds: [setup.inside.workspaceId, strangerWorkspace.id] },
    ] satisfies TMcpGrantAccessSelection[]) {
      const edited = await editAsOpened({
        userId: setup.userId,
        clientId: setup.clientId,
        grant: { permissions: READ_ALL, access },
        isDashboardViewer: false,
      });
      expect(edited).toEqual({
        status: "selection_unavailable",
        field: access.access === "organizations" ? "organizationIds" : "workspaceIds",
      });
    }
    expect(await getMcpGrant(setup.userId, setup.clientId)).toMatchObject({
      access: "workspaces",
      workspaceIds: [setup.inside.workspaceId],
    });
  });

  // Spec story 36: the grant's rows stay when the user loses access, but nothing shows or keeps them.
  describe("after the user loses access to what the grant selects", () => {
    const listed = async () => {
      session.userId = setup.userId;
      const response = await listGrants(new NextRequest("http://localhost:3000/api/internal/mcp-grants"), {
        params: Promise.resolve({}),
      });
      const { data } = (await response.json()) as {
        data: { clients: { clientId: string; access: TMcpGrantAccessSelection }[] };
      };
      return data.clients.find(({ clientId }) => clientId === setup.clientId)?.access;
    };

    /** Acme membership becomes a member's whose team reads only "In": "Out" is lost. */
    const loseOutside = async () => {
      await prisma.membership.update({
        where: { userId_organizationId: { userId: setup.userId, organizationId: setup.acmeId } },
        data: { role: "member" },
      });
      const team = await prisma.team.create({ data: { name: "In only", organizationId: setup.acmeId } });
      await prisma.teamUser.create({ data: { role: "contributor", teamId: team.id, userId: setup.userId } });
      await prisma.workspaceTeam.create({
        data: { permission: "read", teamId: team.id, workspaceId: setup.inside.workspaceId },
      });
      await synchronizeAuthzedIntegrationFixture();
    };

    test("a lost workspace isn't counted, Edit opens without it, and a save drops it without refusing", async () => {
      await setAccess(setup, {
        access: "workspaces",
        workspaceIds: [setup.inside.workspaceId, setup.outside.workspaceId],
      });
      await loseOutside();

      expect(await listed()).toEqual({ access: "workspaces", workspaceIds: [setup.inside.workspaceId] });

      // A permissions-only save, sending the selection Edit opened with.
      const opened = await editAsOpened({
        userId: setup.userId,
        clientId: setup.clientId,
        grant: {
          permissions: { surveys: "read" },
          access: { access: "workspaces", workspaceIds: [setup.inside.workspaceId] },
        },
        isDashboardViewer: false,
      });
      expect(opened.status).toBe("saved");

      // Resending the stored selection, lost id included, is no refusal either: the lost id is dropped.
      await setAccess(setup, {
        access: "workspaces",
        workspaceIds: [setup.inside.workspaceId],
      });
      await prisma.mcpGrantWorkspace.create({
        data: {
          grantId: (await getMcpGrant(setup.userId, setup.clientId))!.id,
          workspaceId: setup.outside.workspaceId,
        },
      });
      const resent = await editAsOpened({
        userId: setup.userId,
        clientId: setup.clientId,
        grant: {
          permissions: READ_ALL,
          access: {
            access: "workspaces",
            workspaceIds: [setup.inside.workspaceId, setup.outside.workspaceId],
          },
        },
        isDashboardViewer: false,
      });
      expect(resent.status).toBe("saved");
      expect(await getMcpGrant(setup.userId, setup.clientId)).toMatchObject({
        workspaceIds: [setup.inside.workspaceId],
      });
    });

    test("adding a workspace the user can no longer select is still refused", async () => {
      await setAccess(setup, { access: "workspaces", workspaceIds: [setup.inside.workspaceId] });
      await loseOutside();

      const edited = await editAsOpened({
        userId: setup.userId,
        clientId: setup.clientId,
        grant: {
          permissions: READ_ALL,
          access: {
            access: "workspaces",
            workspaceIds: [setup.inside.workspaceId, setup.outside.workspaceId],
          },
        },
        isDashboardViewer: false,
      });

      expect(edited).toEqual({ status: "selection_unavailable", field: "workspaceIds" });
    });

    test("an organization now held only as a billing member isn't counted, and a save drops it", async () => {
      await setAccess(setup, { access: "organizations", organizationIds: [setup.acmeId, setup.globexId] });
      await prisma.membership.update({
        where: { userId_organizationId: { userId: setup.userId, organizationId: setup.globexId } },
        data: { role: "billing" },
      });
      await synchronizeAuthzedIntegrationFixture();

      expect(await listed()).toEqual({ access: "organizations", organizationIds: [setup.acmeId] });
      const saved = await editAsOpened({
        userId: setup.userId,
        clientId: setup.clientId,
        grant: {
          permissions: READ_ALL,
          access: { access: "organizations", organizationIds: [setup.acmeId, setup.globexId] },
        },
        isDashboardViewer: false,
      });
      expect(saved.status).toBe("saved");
      expect(await getMcpGrant(setup.userId, setup.clientId)).toMatchObject({
        organizationIds: [setup.acmeId],
      });
    });
  });

  // A narrowing holds its grant's row `FOR UPDATE` from its SpiceDB delete to its commit, and the
  // reconciling projection reads grants `FOR SHARE`: a reconcile can't write the old access back.
  test("a reconcile racing a narrowing waits for it, and leaves the narrowed access", async () => {
    await setAccess(setup, {
      access: "workspaces",
      workspaceIds: [setup.inside.workspaceId, setup.outside.workspaceId],
    });
    let reconcile: Promise<unknown> = Promise.resolve();
    const access: TMcpGrantAccessSelection = {
      access: "workspaces",
      workspaceIds: [setup.inside.workspaceId],
    };
    const readableWorkspaceIds = await readMcpGrantReadableWorkspaceIds(setup.userId, access);

    await prisma.$transaction(
      async (tx) => {
        const ids = { userId: setup.userId, clientId: setup.clientId };
        const before = await lockMcpGrant(tx, ids);
        const narrowed = await narrowMcpGrantAccess(tx, {
          userId: setup.userId,
          before,
          access,
          readableWorkspaceIds,
        });
        if (narrowed.status !== "ok") throw new Error("expected the narrowing to resolve");
        // The old access is gone from SpiceDB; a reconcile now starts while the rows still say the old one.
        reconcile = reconcileMcpGrantRelationships({ grantIds: [before!.id] });
        // Blocked on this transaction's `FOR UPDATE` on the grant row, before its `FOR SHARE` read: the
        // race is established, not hoped for.
        await waitForBlockOn(tx);
        await writeMcpGrant(tx, { ...ids, before, permissions: READ_ALL, access: narrowed.access });
      },
      { timeout: 15_000 }
    );

    await expect(reconcile).resolves.toMatchObject({ status: "projected" });
    expectNotFound(
      await callMcpTool({ accessToken: setup.accessToken }, "get_survey", {
        surveyId: setup.outside.surveyId,
      })
    );
  });
});
