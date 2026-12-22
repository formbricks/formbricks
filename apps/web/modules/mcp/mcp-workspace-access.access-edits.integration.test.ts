import {
  EVERYTHING,
  READ_ALL,
  type TSetup,
  editAsOpened,
  expectNotFound,
  grantVersion,
  listedWorkspaceIds,
  session,
  setAccess,
  setUp,
  sorted,
  spicedbWrites,
} from "./__mocks__/mcp-workspace-access-integration-setup";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { PATCH as patchGrant } from "@/app/api/internal/mcp-grants/[clientId]/route";
import { SAME_ORIGIN_HEADERS } from "@/app/api/v3/lib/test-utils";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { callMcpTool, succeeded, toolText } from "@/integration/mcp-client";
import { authorize, consent } from "@/integration/oauth-flow";
import { drainAuthzedOutbox } from "@/lib/authzed/outbox-processor";
import { auth } from "@/modules/auth/lib/auth";
import { getMcpGrant } from "./grant-store";

describe("organization & workspace access on MCP calls", () => {
  let setup: TSetup;
  beforeEach(async () => {
    setup = await setUp();
  }, 120_000);

  test("an edit narrowing the access applies on the next call with the same token", async () => {
    // Starts from a selection, not All access: removing a workspace has to drop its relationship
    // before the next call, which All access (no relationships at all) would not show.
    await setAccess(setup, {
      access: "workspaces",
      workspaceIds: [setup.inside.workspaceId, setup.outside.workspaceId],
    });
    const before = await callMcpTool({ accessToken: setup.accessToken }, "get_survey", {
      surveyId: setup.outside.surveyId,
    });
    expect(succeeded(before), toolText(before)).toBe(true);

    const edited = await editAsOpened({
      userId: setup.userId,
      clientId: setup.clientId,
      grant: {
        permissions: READ_ALL,
        access: { access: "workspaces", workspaceIds: [setup.inside.workspaceId] },
      },
      isDashboardViewer: false,
    });
    expect(edited.status).toBe("saved");

    expectNotFound(
      await callMcpTool({ accessToken: setup.accessToken }, "get_survey", {
        surveyId: setup.outside.surveyId,
      })
    );
    const kept = await callMcpTool({ accessToken: setup.accessToken }, "get_survey", {
      surveyId: setup.inside.surveyId,
    });
    expect(succeeded(kept), toolText(kept)).toBe(true);
  });

  // The safe direction always wins (spec story 32): a narrowing removes the relationships before it
  // commits, or not at all; a widening commits and adds them after, best-effort.
  test("an edit narrowing the access is refused, and changes nothing, when SpiceDB can't drop the reach", async () => {
    await setAccess(setup, {
      access: "workspaces",
      workspaceIds: [setup.inside.workspaceId, setup.outside.workspaceId],
    });
    spicedbWrites.failing = true;
    try {
      await expect(
        editAsOpened({
          userId: setup.userId,
          clientId: setup.clientId,
          grant: {
            permissions: READ_ALL,
            access: { access: "workspaces", workspaceIds: [setup.inside.workspaceId] },
          },
          isDashboardViewer: false,
        })
      ).rejects.toThrow("SpiceDB is down");
    } finally {
      spicedbWrites.failing = false;
    }

    expect(await getMcpGrant(setup.userId, setup.clientId)).toMatchObject({
      access: "workspaces",
      workspaceIds: sorted(setup.inside.workspaceId, setup.outside.workspaceId),
    });
    const still = await callMcpTool({ accessToken: setup.accessToken }, "get_survey", {
      surveyId: setup.outside.surveyId,
    });
    expect(succeeded(still), toolText(still)).toBe(true);
  });

  // N7 (round 5): Edit deletes what a narrowing removes from SpiceDB before its transaction commits. If the
  // transaction then fails, its rows still select the old access, and the outbox event they would queue
  // rolled back with it. The repair must survive that, and not depend on the reconcile right after it,
  // which fails here with SpiceDB down too.
  test("an edit that fails after narrowing SpiceDB leaves a durable repair of the committed access", async () => {
    const both = sorted(setup.inside.workspaceId, setup.outside.workspaceId);
    await setAccess(setup, { access: "workspaces", workspaceIds: both });
    await drainAuthzedOutbox();
    spicedbWrites.afterNext = async () => {
      // The narrowing's delete reached SpiceDB: end the transaction holding the grant row, and take SpiceDB
      // down for the reconcile that follows the failure.
      await prisma.$queryRaw`
        SELECT pg_terminate_backend(l."pid") FROM pg_locks l JOIN pg_class c ON c."oid" = l."relation"
        WHERE c."relname" = 'McpGrant' AND l."pid" <> pg_backend_pid()`;
      spicedbWrites.failing = true;
    };
    try {
      await expect(
        editAsOpened({
          userId: setup.userId,
          clientId: setup.clientId,
          grant: {
            permissions: READ_ALL,
            access: { access: "workspaces", workspaceIds: [setup.inside.workspaceId] },
          },
          isDashboardViewer: false,
        })
      ).rejects.toThrow(/terminating connection due to administrator command|not queryable/);
    } finally {
      spicedbWrites.failing = false;
      spicedbWrites.afterNext = null;
    }
    expect(await getMcpGrant(setup.userId, setup.clientId)).toMatchObject({ workspaceIds: both });
    expectNotFound(
      await callMcpTool({ accessToken: setup.accessToken }, "get_survey", {
        surveyId: setup.outside.surveyId,
      })
    );

    // The outbox alone, as the worker delivers it: no backfill, no other save.
    await drainAuthzedOutbox();

    const repaired = await callMcpTool({ accessToken: setup.accessToken }, "get_survey", {
      surveyId: setup.outside.surveyId,
    });
    expect(succeeded(repaired), toolText(repaired)).toBe(true);
  });

  test("an edit widening the access is saved when SpiceDB is down, and the outbox adds the reach", async () => {
    await setAccess(setup, { access: "workspaces", workspaceIds: [setup.inside.workspaceId] });
    spicedbWrites.failing = true;
    try {
      await setAccess(setup, {
        access: "workspaces",
        workspaceIds: [setup.inside.workspaceId, setup.outside.workspaceId],
      });
    } finally {
      spicedbWrites.failing = false;
    }
    // Saved, but not reached until the relationship is written.
    expectNotFound(
      await callMcpTool({ accessToken: setup.accessToken }, "get_survey", {
        surveyId: setup.outside.surveyId,
      })
    );

    await synchronizeAuthzedIntegrationFixture();
    const after = await callMcpTool({ accessToken: setup.accessToken }, "get_survey", {
      surveyId: setup.outside.surveyId,
    });
    expect(succeeded(after), toolText(after)).toBe(true);
  });

  // Revoke doesn't depend on SpiceDB: the deleted grant row is what ends the access.
  test("Revoke goes through while SpiceDB is down, the next call answers 401, and the outbox cleans up", async () => {
    await setAccess(setup, { access: "workspaces", workspaceIds: [setup.inside.workspaceId] });
    const consentRow = await prisma.oauthConsent.findFirstOrThrow({
      where: { userId: setup.userId, clientId: setup.clientId },
    });
    spicedbWrites.failing = true;
    try {
      await auth.api.deleteOAuthConsent({
        body: { id: consentRow.id },
        headers: new Headers({ cookie: setup.cookie }),
      });
    } finally {
      spicedbWrites.failing = false;
    }

    expect(await getMcpGrant(setup.userId, setup.clientId)).toBeNull();
    const after = await callMcpTool({ accessToken: setup.accessToken }, "list_workspaces", {});
    expect(after.status).toBe(401);
    // The delete queued the grant; the outbox removes what the post-commit removal couldn't.
    await synchronizeAuthzedIntegrationFixture();
  });

  test("a consent re-approval narrowing the access fails, changing nothing, when SpiceDB can't drop it", async () => {
    await setAccess(setup, {
      access: "workspaces",
      workspaceIds: [setup.inside.workspaceId, setup.outside.workspaceId],
    });
    const { target } = await authorize(setup.cookie, setup.clientId, EVERYTHING, { prompt: "consent" });
    spicedbWrites.failing = true;
    let response: Response;
    try {
      response = await consent(setup.cookie, target, {
        accept: true,
        mcp_grant: { permissions: READ_ALL, access: "workspaces", workspaceIds: [setup.inside.workspaceId] },
      });
    } finally {
      spicedbWrites.failing = false;
    }

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ code: "mcp_grant_not_saved" });
    expect(await getMcpGrant(setup.userId, setup.clientId)).toMatchObject({
      access: "workspaces",
      workspaceIds: sorted(setup.inside.workspaceId, setup.outside.workspaceId),
    });
    const still = await callMcpTool({ accessToken: setup.accessToken }, "get_survey", {
      surveyId: setup.outside.surveyId,
    });
    expect(succeeded(still), toolText(still)).toBe(true);
  });

  // The consent hook checks the cap after it resolves the access. A refusal there must come before the
  // SpiceDB delete: the rows stay as they were on a refusal, so a delete already applied would leave
  // SpiceDB narrower than the rows, with nothing to repair it.
  test("an approval refused for a grant the scopes leave nothing of keeps SpiceDB matching the rows", async () => {
    await setAccess(setup, {
      access: "workspaces",
      workspaceIds: [setup.inside.workspaceId, setup.outside.workspaceId],
    });
    const { target } = await authorize(setup.cookie, setup.clientId, "openid offline_access surveys:read", {
      prompt: "consent",
    });

    const response = await consent(setup.cookie, target, {
      accept: true,
      mcp_grant: {
        permissions: { workflows: "read" },
        access: "workspaces",
        workspaceIds: [setup.inside.workspaceId],
      },
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "mcp_grant_beyond_scopes" });
    expect(await getMcpGrant(setup.userId, setup.clientId)).toMatchObject({
      access: "workspaces",
      workspaceIds: sorted(setup.inside.workspaceId, setup.outside.workspaceId),
    });
    // SpiceDB still reaches the workspace the refused approval would have dropped.
    expect(await listedWorkspaceIds(setup)).toEqual(
      sorted(setup.inside.workspaceId, setup.outside.workspaceId)
    );
    const still = await callMcpTool({ accessToken: setup.accessToken }, "get_survey", {
      surveyId: setup.outside.surveyId,
    });
    expect(succeeded(still), toolText(still)).toBe(true);
  });

  test("a crafted approval naming a workspace the user can't select is refused, and saves nothing", async () => {
    await setAccess(setup, { access: "workspaces", workspaceIds: [setup.inside.workspaceId] });
    const stranger = await prisma.organization.create({ data: { name: "Stranger" } });
    const foreign = await prisma.workspace.create({
      data: { name: "Not mine", organizationId: stranger.id },
    });
    await synchronizeAuthzedIntegrationFixture();
    const { target } = await authorize(setup.cookie, setup.clientId, EVERYTHING, { prompt: "consent" });

    const response = await consent(setup.cookie, target, {
      accept: true,
      mcp_grant: { permissions: READ_ALL, access: "workspaces", workspaceIds: [foreign.id] },
    });

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      error: "invalid_request",
      error_description: "Pick only workspaces you have access to.",
      code: "mcp_grant_selection_unavailable",
    });
    expect(await getMcpGrant(setup.userId, setup.clientId)).toMatchObject({
      access: "workspaces",
      workspaceIds: [setup.inside.workspaceId],
    });
  });

  // Smoke: Edit with SpiceDB down answered the wrapper's generic 500, which the toast showed as "An
  // unexpected error occurred". It answers what the consent screen does for the same failure.
  test("Edit answers mcp_grant_not_saved, changing nothing, when SpiceDB can't drop the reach", async () => {
    await setAccess(setup, {
      access: "workspaces",
      workspaceIds: [setup.inside.workspaceId, setup.outside.workspaceId],
    });
    session.userId = setup.userId;
    spicedbWrites.failing = true;
    let response: Response;
    try {
      response = await patchGrant(
        new NextRequest(`http://localhost/api/internal/mcp-grants/${setup.clientId}`, {
          method: "PATCH",
          headers: { ...SAME_ORIGIN_HEADERS, "content-type": "application/json" },
          body: JSON.stringify({
            permissions: READ_ALL,
            access: "workspaces",
            workspaceIds: [setup.inside.workspaceId],
            expectedUpdatedAt: await grantVersion(setup),
          }),
        }),
        { params: Promise.resolve({ clientId: setup.clientId }) }
      );
    } finally {
      spicedbWrites.failing = false;
      session.userId = "";
    }

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      code: "mcp_grant_not_saved",
      detail: "The access you chose couldn't be saved, so nothing changed. Try again.",
    });
    expect(await getMcpGrant(setup.userId, setup.clientId)).toMatchObject({
      workspaceIds: sorted(setup.inside.workspaceId, setup.outside.workspaceId),
    });
  });
});
