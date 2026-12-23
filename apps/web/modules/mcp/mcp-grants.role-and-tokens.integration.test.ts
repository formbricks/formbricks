import {
  EVERYTHING,
  type TSetup,
  expectUnauthenticated,
  listSurveys,
  problemOf,
  renameSurvey,
  setUp,
} from "./__mocks__/mcp-grants-integration-setup";
import { decodeJwt } from "jose";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { callMcpTool, succeeded, toolText } from "@/integration/mcp-client";
import { approve, authorize, exchangeCode, grant, refresh } from "@/integration/oauth-flow";
import { revokeAllUserOAuthGrants, revokeMcpClient } from "@/modules/auth/lib/mcp-grant-revocation";
import { mcpGrantAccessTokenClaims } from "@/modules/auth/lib/mcp-grant-token-claim";
import { queueAuditEventBackground } from "@/modules/ee/audit-logs/lib/handler";
import { revokeCredentials } from "@/modules/ee/data-retention/sweep/members-sweeper";
import { createApiKey } from "@/modules/organization/settings/api-keys/lib/api-key";
// The data migration under test (auto-discovered by the migration runner at deploy).
import { backfillMcpGrants } from "../../../../packages/database/migration/20261112120001_backfill_mcp_grants/migration";
import { getMcpGrant } from "./grant-store";

describe("a connection's grant", () => {
  let setup: TSetup;
  beforeEach(async () => {
    vi.mocked(queueAuditEventBackground).mockClear();
    setup = await setUp();
  }, 120_000);

  // Issue times count whole seconds and come from each pod's clock, so they can't tell an old token from a
  // new grant made in the same second, or on a pod whose clock runs behind. The grant a token was issued
  // under can: here the new grant is dated in the old token's own second.
  test("a token stays refused under a new grant made in the second it was issued", async () => {
    const before = await grant(setup.cookie, setup.clientId, EVERYTHING);
    const issuedAt = new Date((decodeJwt(before.access_token).iat as number) * 1000);
    const old = await getMcpGrant(setup.userId, setup.clientId);
    await prisma.mcpGrant.delete({ where: { id: old!.id } });
    await prisma.mcpGrant.create({
      data: {
        userId: setup.userId,
        clientId: setup.clientId,
        access: "all",
        permissions: old!.permissions,
        createdAt: issuedAt,
      },
    });

    expectUnauthenticated(await listSurveys(before.access_token, setup));
  });

  // A token minted while its connection had no grant names none (`mcp_grant: null`), so a grant made for
  // the connection later, even in the token's own second, doesn't take it in. Only a token from the
  // previous release, with no claim at all, is checked by its issue time.
  test("a token minted while the connection had no grant stays refused once one is made", async () => {
    const { code, verifier } = await approve(setup.cookie, setup.clientId, EVERYTHING);
    const old = await getMcpGrant(setup.userId, setup.clientId);
    await prisma.mcpGrant.deleteMany({ where: { userId: setup.userId } });
    const exchanged = await exchangeCode(setup.clientId, code, verifier);
    const accessToken = exchanged.body.access_token as string;
    expect(decodeJwt(accessToken)).toHaveProperty("mcp_grant", null);

    await prisma.mcpGrant.create({
      data: {
        userId: setup.userId,
        clientId: setup.clientId,
        access: "all",
        permissions: old!.permissions,
        createdAt: new Date((decodeJwt(accessToken).iat as number) * 1000),
      },
    });

    expectUnauthenticated(await listSurveys(accessToken, setup));
  });

  // The control for the skipConsent case (mcp-skip-consent-grant.integration.test.ts): a consent client's
  // pending code, issued before Revoke, is refused at the exchange too, and so after every bulk end.
  test.each([
    ["Revoke", (fixture: TSetup) => revokeMcpClient({ userId: fixture.userId, clientId: fixture.clientId })],
    [
      "ending every grant the user holds",
      (fixture: TSetup) => prisma.$transaction((tx) => revokeAllUserOAuthGrants(tx, fixture.userId)),
    ],
  ])("a sign-in code issued before %s is refused at the exchange", async (_case, end) => {
    await grant(setup.cookie, setup.clientId, EVERYTHING);
    // The consent already covers the scopes, so authorize answers with a code at once.
    const pending = await authorize(setup.cookie, setup.clientId, EVERYTHING);
    const code = pending.target.searchParams.get("code");
    expect(code, pending.target.toString()).toBeTruthy();

    await end(setup);
    const exchanged = await exchangeCode(setup.clientId, code as string, pending.verifier);

    expect(exchanged.body.error, JSON.stringify(exchanged.body)).toBe("invalid_grant");
    expect(await prisma.oauthRefreshToken.count({ where: { userId: setup.userId, revoked: null } })).toBe(0);
  });

  test("ending every grant a user holds (deactivation, SSO recovery) refuses the next call", async () => {
    const { access_token } = await grant(setup.cookie, setup.clientId, EVERYTHING);

    const revoked = await prisma.$transaction((tx) => revokeAllUserOAuthGrants(tx, setup.userId));

    expect(revoked.grantsDeleted).toBe(1);
    expectUnauthenticated(await listSurveys(access_token, setup));
  });

  test("a deactivated member's grants end with one audit entry each, by the system, under their organization", async () => {
    await grant(setup.cookie, setup.clientId, EVERYTHING);
    const grantId = (await getMcpGrant(setup.userId, setup.clientId))?.id;
    await prisma.user.update({ where: { id: setup.userId }, data: { isActive: false } });
    vi.mocked(queueAuditEventBackground).mockClear();

    await revokeCredentials(setup.userId);

    expect(await getMcpGrant(setup.userId, setup.clientId)).toBeNull();
    expect(queueAuditEventBackground).toHaveBeenCalledTimes(1);
    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "deleted",
        targetType: "mcpGrant",
        targetId: grantId,
        userId: "system",
        userType: "system",
        organizationId: setup.organizationId,
        newObject: {
          before: expect.objectContaining({ clientId: setup.clientId, access: "all" }),
          after: null,
        },
      })
    );
  });

  test("a connection with no grant is refused, and its refresh ends it", async () => {
    const { access_token, refresh_token } = await grant(setup.cookie, setup.clientId, EVERYTHING);
    await prisma.mcpGrant.deleteMany({ where: { userId: setup.userId } });

    expectUnauthenticated(await listSurveys(access_token, setup));

    // The refresh is refused and the consent goes, so the client's next authorize shows the consent
    // screen again and Allow writes a grant, instead of skipping it on a consent with no grant.
    const refreshed = await refresh(setup.clientId, refresh_token);
    expect(refreshed.status).toBe(400);
    expect(refreshed.body).toMatchObject({ error: "invalid_grant" });
    expect(await prisma.oauthConsent.count({ where: { userId: setup.userId } })).toBe(0);
  });

  test("a refresh of a connection with a grant still works", async () => {
    const { refresh_token } = await grant(setup.cookie, setup.clientId, EVERYTHING);

    const refreshed = await refresh(setup.clientId, refresh_token);

    expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
    expect(succeeded(await listSurveys(refreshed.body.access_token as string, setup))).toBe(true);
  });

  test("calls with an API key have no grant and work as before", async () => {
    const { actualKey } = await createApiKey(setup.organizationId, setup.userId, {
      label: "mcp",
      workspacePermissions: [{ workspaceId: setup.workspaceId, permission: "write" }],
      organizationAccess: { accessControl: { read: false, write: false } },
    });
    await synchronizeAuthzedIntegrationFixture();

    const listed = await callMcpTool({ apiKey: actualKey }, "list_surveys", {
      workspaceId: setup.workspaceId,
    });
    expect(succeeded(listed), toolText(listed)).toBe(true);
    const renamed = await callMcpTool({ apiKey: actualKey }, "patch_survey", {
      surveyId: setup.surveyId,
      data: { name: "By key" },
    });
    expect(succeeded(renamed), toolText(renamed)).toBe(true);
  });
});

describe("the user's own role caps the grant", () => {
  test("a Write grant can't write where the user may only read", async () => {
    const setup = await setUp("readOnlyMember");
    const { access_token } = await grant(setup.cookie, setup.clientId, EVERYTHING);
    expect((await getMcpGrant(setup.userId, setup.clientId))?.permissions.surveys).toBe("write");

    expect(succeeded(await listSurveys(access_token, setup))).toBe(true);
    const renamed = await renameSurvey(access_token, setup);
    expect(renamed.result?.isError).toBe(true);
    const problem = problemOf(renamed);
    expect(problem).toMatchObject({ status: 403, code: "forbidden" });
    expect(problem.detail).not.toMatch(/^Not permitted/);
    expect(await prisma.survey.findUnique({ where: { id: setup.surveyId } })).toMatchObject({
      name: "Draft",
    });
  }, 120_000);
});

describe("connections from before grants existed", () => {
  const runBackfill = () => backfillMcpGrants.run!({ prisma: prisma as never, tx: prisma as never });

  test("keep the access their scopes gave, with Tags at No access, and their tokens keep working", async () => {
    const setup = await setUp();
    // What an upgraded instance holds: a consent, no grant, and an access token without the grant claim,
    // issued by the previous release a while after the connection was made.
    const { code, verifier } = await approve(setup.cookie, setup.clientId, EVERYTHING);
    await prisma.mcpGrant.deleteMany({ where: { userId: setup.userId } });
    // The previous release minted tokens without the grant claim.
    vi.mocked(mcpGrantAccessTokenClaims).mockResolvedValueOnce({});
    const exchanged = await exchangeCode(setup.clientId, code, verifier);
    const accessToken = exchanged.body.access_token as string;
    expect(decodeJwt(accessToken)).not.toHaveProperty("mcp_grant");
    await prisma.oauthConsent.updateMany({
      where: { userId: setup.userId },
      data: { createdAt: new Date(Date.now() - 60_000) },
    });
    expectUnauthenticated(await listSurveys(accessToken, setup));
    // The backfill runs in a later second than the token was issued: a grant it dated when it ran would be
    // newer than the token, and the token refused.
    await new Promise((resolve) => setTimeout(resolve, 1_100));

    await runBackfill();

    const stored = await getMcpGrant(setup.userId, setup.clientId);
    expect(stored?.access).toBe("all");
    expect(stored?.permissions).toEqual({
      surveys: "write",
      creatives: "write",
      surveyStyling: "write",
      responses: "write",
      workflows: "write",
      workflowRuns: "read",
      charts: "write",
      dashboards: "write",
      feedbackRecords: "write",
      feedbackDatasets: "read",
    });
    expect(succeeded(await listSurveys(accessToken, setup))).toBe(true);
    expect(succeeded(await renameSurvey(accessToken, setup))).toBe(true);
  }, 120_000);

  test("a read-only consent stays read-only, and a re-run changes nothing", async () => {
    const setup = await setUp();
    await grant(setup.cookie, setup.clientId, "openid surveys:read responses:read");
    await prisma.mcpGrant.deleteMany({ where: { userId: setup.userId } });

    await runBackfill();
    const first = await getMcpGrant(setup.userId, setup.clientId);
    await runBackfill();

    expect(first?.permissions).toEqual({
      surveys: "read",
      creatives: "read",
      surveyStyling: "read",
      responses: "read",
    });
    expect(await getMcpGrant(setup.userId, setup.clientId)).toEqual(first);
    expect(await prisma.mcpGrant.count()).toBe(1);
  }, 120_000);
  test("a Dashboard viewer's wider consent becomes what the consent screen offers a viewer", async () => {
    const setup = await setUp();
    await grant(setup.cookie, setup.clientId, EVERYTHING);
    await prisma.mcpGrant.deleteMany({ where: { userId: setup.userId } });
    // Made a viewer after consenting, on an instance whose role change didn't end the consent.
    await prisma.membership.update({
      where: { userId_organizationId: { userId: setup.userId, organizationId: setup.organizationId } },
      data: { role: "dashboard_viewer" },
    });

    await runBackfill();

    expect((await getMcpGrant(setup.userId, setup.clientId))?.permissions).toEqual({
      charts: "read",
      dashboards: "read",
    });
  }, 120_000);

  test("a user who is a viewer in one organization and a member in another keeps their scopes' levels", async () => {
    const setup = await setUp();
    await grant(setup.cookie, setup.clientId, "openid dashboards:read dashboards:write");
    await prisma.mcpGrant.deleteMany({ where: { userId: setup.userId } });
    const other = await prisma.organization.create({ data: { name: "Viewer org" } });
    await prisma.membership.create({
      data: { userId: setup.userId, organizationId: other.id, role: "dashboard_viewer", accepted: true },
    });

    await runBackfill();

    expect((await getMcpGrant(setup.userId, setup.clientId))?.permissions).toEqual({
      charts: "write",
      dashboards: "write",
    });
  }, 120_000);
});
