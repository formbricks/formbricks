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
import { type TMcpToolCallOutcome, callMcpTool, succeeded, toolText } from "@/integration/mcp-client";
import { authorize, exchangeCode, grant, refresh, waitPastRevocation } from "@/integration/oauth-flow";
import { lockUserRow, waitForBlockOn } from "@/integration/postgres-locks";
import { auth } from "@/modules/auth/lib/auth";
import { revokeMcpClient } from "@/modules/auth/lib/mcp-grant-revocation";
import { markOAuthRevocation } from "@/modules/auth/lib/oauth-revocation-marker";
import { queueAuditEventBackground } from "@/modules/ee/audit-logs/lib/handler";
import type { TMcpGrantPermissions } from "./grant";
import { getMcpGrant, lockMcpGrant, writeMcpGrant } from "./grant-store";

const setGrant = (setup: TSetup, permissions: TMcpGrantPermissions) =>
  prisma.$transaction(async (tx) => {
    const ids = { userId: setup.userId, clientId: setup.clientId };
    return writeMcpGrant(tx, { ...ids, before: await lockMcpGrant(tx, ids), permissions });
  });

const archiveSurvey = (accessToken: string, setup: TSetup) =>
  callMcpTool({ accessToken }, "archive_survey", { surveyId: setup.surveyId, confirm: true });

const restoreSurvey = (accessToken: string, setup: TSetup) =>
  callMcpTool({ accessToken }, "restore_survey", { surveyId: setup.surveyId });

/** A tool the grant refused: a 403 tool result naming what the grant would have to give. */
const expectNotPermitted = (outcome: TMcpToolCallOutcome, needs: string) => {
  expect(outcome.result?.isError, toolText(outcome)).toBe(true);
  const problem = problemOf(outcome);
  expect(problem).toMatchObject({ status: 403, code: "forbidden" });
  expect(problem.detail).toMatch(/^Not permitted: /);
  expect(problem.detail).toContain(needs);
};

describe("a connection's grant", () => {
  let setup: TSetup;
  beforeEach(async () => {
    vi.mocked(queueAuditEventBackground).mockClear();
    setup = await setUp();
  }, 120_000);

  test("Allow creates the grant at the levels the client asked for, and audits it", async () => {
    await grant(setup.cookie, setup.clientId, "openid offline_access surveys:read responses:write");

    const stored = await getMcpGrant(setup.userId, setup.clientId);
    expect(stored).toMatchObject({
      access: "all",
      permissions: {
        surveys: "read",
        creatives: "read",
        surveyStyling: "read",
        invites: "read",
        embeddedData: "read",
        responses: "write",
        tags: "write",
      },
    });
    expect(Object.keys(stored?.permissions ?? {}).sort()).toEqual(
      ["creatives", "embeddedData", "invites", "responses", "surveyStyling", "surveys", "tags"].sort()
    );
    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "created",
        targetType: "mcpGrant",
        targetId: stored?.id,
        userId: setup.userId,
        organizationId: setup.organizationId,
        status: "success",
        oldObject: null,
        newObject: {
          before: null,
          after: expect.objectContaining({
            clientId: setup.clientId,
            access: "all",
            // Every permission is spelled out, No access included.
            permissions: expect.objectContaining({ surveys: "read", tags: "write", contacts: "none" }),
          }),
        },
      })
    );
  });

  test("No access refuses the permission's tools, naming the permission and level", async () => {
    const { access_token } = await grant(setup.cookie, setup.clientId, EVERYTHING);
    await setGrant(setup, { responses: "write" });

    expectNotPermitted(await listSurveys(access_token, setup), "Surveys: Read");
  });

  test("Read reads but can't write or archive", async () => {
    const { access_token } = await grant(setup.cookie, setup.clientId, EVERYTHING);
    await setGrant(setup, { surveys: "read" });

    expect(succeeded(await listSurveys(access_token, setup))).toBe(true);
    expectNotPermitted(await renameSurvey(access_token, setup), "Surveys: Write");
    expectNotPermitted(await archiveSurvey(access_token, setup), "Surveys: Write");
    expect(await prisma.survey.findUnique({ where: { id: setup.surveyId } })).toMatchObject({
      name: "Draft",
      archivedAt: null,
    });

    await prisma.survey.update({ where: { id: setup.surveyId }, data: { archivedAt: new Date() } });
    expectNotPermitted(await restoreSurvey(access_token, setup), "Surveys: Write");
    expect((await prisma.survey.findUnique({ where: { id: setup.surveyId } }))?.archivedAt).toBeInstanceOf(
      Date
    );
  });

  test("Write reads, writes, archives and restores", async () => {
    const { access_token } = await grant(setup.cookie, setup.clientId, EVERYTHING);
    await setGrant(setup, { surveys: "write" });

    expect(succeeded(await listSurveys(access_token, setup))).toBe(true);
    const renamed = await renameSurvey(access_token, setup);
    expect(succeeded(renamed), toolText(renamed)).toBe(true);
    const archived = await archiveSurvey(access_token, setup);
    expect(succeeded(archived), toolText(archived)).toBe(true);
    expect(await prisma.survey.findUnique({ where: { id: setup.surveyId } })).toMatchObject({
      archivedAt: expect.any(Date),
    });

    const restored = await restoreSurvey(access_token, setup);
    expect(succeeded(restored), toolText(restored)).toBe(true);
    expect(await prisma.survey.findUnique({ where: { id: setup.surveyId } })).toMatchObject({
      archivedAt: null,
    });
  });

  test("a narrowed grant applies to the next call with the same token", async () => {
    const { access_token } = await grant(setup.cookie, setup.clientId, EVERYTHING);
    expect(succeeded(await renameSurvey(access_token, setup))).toBe(true);

    await setGrant(setup, { surveys: "read" });

    expectNotPermitted(await renameSurvey(access_token, setup), "Surveys: Write");
  });

  test("the token's scopes still cap the grant", async () => {
    const { access_token } = await grant(setup.cookie, setup.clientId, "openid surveys:read");
    await setGrant(setup, { surveys: "write" });

    const renamed = await renameSurvey(access_token, setup);
    expect(renamed.result?.isError).toBe(true);
    expect(toolText(renamed)).toContain("surveys:write");
  });

  test("Revoke deletes the consent and the grant, audits it, and the next call is refused", async () => {
    const { access_token } = await grant(setup.cookie, setup.clientId, EVERYTHING);
    expect(succeeded(await listSurveys(access_token, setup))).toBe(true);
    const grantId = (await getMcpGrant(setup.userId, setup.clientId))?.id;
    const consent = await prisma.oauthConsent.findFirstOrThrow({
      where: { userId: setup.userId, clientId: setup.clientId },
    });

    await auth.api.deleteOAuthConsent({
      body: { id: consent.id },
      headers: new Headers({ cookie: setup.cookie }),
    });

    expect(await getMcpGrant(setup.userId, setup.clientId)).toBeNull();
    expect(await prisma.oauthConsent.count({ where: { userId: setup.userId } })).toBe(0);
    expectUnauthenticated(await listSurveys(access_token, setup));
    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "deleted",
        targetType: "mcpGrant",
        targetId: grantId,
        userId: setup.userId,
        organizationId: setup.organizationId,
        newObject: { before: expect.objectContaining({ clientId: setup.clientId }), after: null },
      })
    );
  });

  // A reconciling pass holds the grant row FOR SHARE across its SpiceDB calls, for up to 30 s. Revoke
  // waits that out rather than fail at the app client's 20-second transaction budget.
  test("Revoke waits for a reconciling pass holding the grant row, rather than timing out", async () => {
    await grant(setup.cookie, setup.clientId, EVERYTHING);
    const grantId = (await getMcpGrant(setup.userId, setup.clientId))?.id as string;

    let revoked: ReturnType<typeof revokeMcpClient> | undefined;
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM "McpGrant" WHERE "id" = ${grantId} FOR SHARE`;
        revoked = revokeMcpClient({ userId: setup.userId, clientId: setup.clientId });
        await waitForBlockOn(tx);
        // Longer than the app client's 20-second transaction budget (APP_TRANSACTION_TIMEOUT_MS).
        await new Promise((resolve) => setTimeout(resolve, 21_000));
      },
      { timeout: 30_000 }
    );

    await expect(revoked).resolves.not.toBeNull();
    expect(await getMcpGrant(setup.userId, setup.clientId)).toBeNull();
  }, 60_000);

  // N3: the token endpoint's before-hook accepts a code, then a Revoke and a new approval land before the
  // claim names the grant. The claim must not name the replacement grant for a code issued before the
  // Revoke: it re-checks the mark, under the user's row a revocation holds, and names none.
  test("a code issued before a Revoke never names the grant a later approval made", async () => {
    await grant(setup.cookie, setup.clientId, EVERYTHING);
    const pending = await authorize(setup.cookie, setup.clientId, EVERYTHING);
    const code = pending.target.searchParams.get("code") as string;
    expect(code, pending.target.toString()).toBeTruthy();

    let exchanged: ReturnType<typeof exchangeCode> | undefined;
    let replacementId = "";
    await prisma.$transaction(
      async (tx) => {
        await lockUserRow(tx, setup.userId);
        exchanged = exchangeCode(setup.clientId, code, pending.verifier);
        await waitForBlockOn(tx);
        // What Revoke then a new approval leave behind: the mark, and a new grant for the client.
        await markOAuthRevocation({ userId: setup.userId, clientId: setup.clientId });
        await tx.mcpGrant.deleteMany({ where: { userId: setup.userId, clientId: setup.clientId } });
        replacementId = (
          await tx.mcpGrant.create({
            data: {
              userId: setup.userId,
              clientId: setup.clientId,
              access: "all",
              permissions: { surveys: "read" },
            },
            select: { id: true },
          })
        ).id;
      },
      { timeout: 15_000 }
    );

    const response = await (exchanged as ReturnType<typeof exchangeCode>);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const claim = decodeJwt(response.body.access_token as string).mcp_grant;
    expect(claim).not.toBe(replacementId);
    expect(claim).toBeNull();
  });

  // The provider has spent the code by the time the claim reads the grant, so the exchange can't fail. With
  // the user's row held past the claim's 2 s lock timeout (a slow Revoke or member removal), the claim gives
  // up rather than holding the exchange for the Revoke's 35 s budget, and the token names no grant: it is
  // refused until the client authorizes again. (The provider's own token insert, whose foreign key takes
  // the user's row `FOR KEY SHARE`, still waits for the row; that wait is upstream's.)
  test("a code exchanged while the user's row is held past the lock timeout names no grant", async () => {
    await grant(setup.cookie, setup.clientId, EVERYTHING);
    const pending = await authorize(setup.cookie, setup.clientId, EVERYTHING);
    const code = pending.target.searchParams.get("code") as string;
    expect(code, pending.target.toString()).toBeTruthy();

    let exchanged: ReturnType<typeof exchangeCode> | undefined;
    await prisma.$transaction(
      async (tx) => {
        await lockUserRow(tx, setup.userId);
        exchanged = exchangeCode(setup.clientId, code, pending.verifier);
        await waitForBlockOn(tx);
        // Past the claim's 2 s lock timeout: what is being tested is that wait running out.
        await new Promise((resolve) => setTimeout(resolve, 2_500));
      },
      { timeout: 15_000 }
    );

    const response = await (exchanged as ReturnType<typeof exchangeCode>);
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    const accessToken = response.body.access_token as string;
    // The user still has the grant: only the lock timeout can have left the claim empty.
    expect(await getMcpGrant(setup.userId, setup.clientId)).not.toBeNull();
    expect(decodeJwt(accessToken).mcp_grant).toBeNull();
    expectUnauthenticated(await listSurveys(accessToken, setup));
  });

  // The grant is keyed on the user and the client, so approving the client again after Revoke makes a new
  // one under the same key. A token from before the Revoke must stay refused: it was ended with the old one.
  test("a token minted before Revoke stays refused after the user approves the client again", async () => {
    const before = await grant(setup.cookie, setup.clientId, EVERYTHING);
    expect(await revokeMcpClient({ userId: setup.userId, clientId: setup.clientId })).not.toBeNull();
    // A sign-in code issued within the skew of the Revoke is refused, so the new approval waits that out.
    await waitPastRevocation();

    const after = await grant(setup.cookie, setup.clientId, EVERYTHING);

    expectUnauthenticated(await listSurveys(before.access_token, setup));
    expect(succeeded(await listSurveys(after.access_token, setup))).toBe(true);
  });

  // N3 (round 5): a refresh in flight while a Revoke and a new approval commit can rotate a token the
  // Revoke's token update missed, then find the new grant and consent in place. What decides is the mark:
  // a presented refresh token issued before it was revoked, whatever grant stands now.
  test("a refresh presenting a token from before a Revoke is refused, though a new grant stands", async () => {
    const before = await grant(setup.cookie, setup.clientId, EVERYTHING);
    // What the Revoke and the new approval leave behind when the Revoke's token update missed this token:
    // the mark, a replacement grant, and the consent the approval wrote.
    await markOAuthRevocation({ userId: setup.userId, clientId: setup.clientId });
    const replaced = await getMcpGrant(setup.userId, setup.clientId);
    await prisma.mcpGrant.delete({ where: { id: replaced!.id } });
    await prisma.mcpGrant.create({
      data: {
        userId: setup.userId,
        clientId: setup.clientId,
        access: "all",
        permissions: replaced!.permissions,
      },
    });

    const refused = await refresh(setup.clientId, before.refresh_token);
    expect(refused.status, JSON.stringify(refused.body)).toBe(400);
    expect(refused.body).toMatchObject({ error: "invalid_grant" });

    // The new approval's own tokens, issued after the mark, keep refreshing.
    await waitPastRevocation();
    const after = await grant(setup.cookie, setup.clientId, EVERYTHING);
    expect((await refresh(setup.clientId, after.refresh_token)).status).toBe(200);
  });
});
