import {
  SCOPE,
  consentOf,
  grant,
  liveTokens,
  registerRevokeClient,
  signIn,
  waitForRefreshToBlockOn,
} from "./__mocks__/oauth-grant-revocation-integration-setup";
import { randomBytes } from "node:crypto";
import { describe, expect, test } from "vitest";
import { prisma } from "@formbricks/database";
import { ORIGIN, authorize, handle, refresh } from "@/integration/oauth-flow";

/** Live refresh tokens carrying `scope`, i.e. ones that could still mint an access token with it. */
const liveRefreshTokensWith = (userId: string, clientId: string, scope: string): Promise<number> =>
  prisma.oauthRefreshToken.count({
    where: { userId, clientId, revoked: null, expiresAt: { gt: new Date() }, scopes: { has: scope } },
  });

describe("narrowing an OAuth app's consent ends the tokens beyond it (ENG-3529, real Postgres)", () => {
  // The same grant without respondent data. It keeps `offline_access`, so the narrowed grant still gets
  // a refresh token, which has to keep working.
  const NARROW = ["surveys:read", "offline_access"].join(" ");

  test("re-approving with fewer scopes revokes the older tokens; the narrowed grant keeps refreshing", async () => {
    const { cookie, userId } = await signIn();
    const clientId = await registerRevokeClient();
    const wide = await grant(cookie, clientId);
    const rotated = await refresh(clientId, wide.refresh_token);

    const narrow = await grant(cookie, clientId, { scope: NARROW, prompt: "consent" });

    expect((await consentOf(userId, clientId)).scopes.sort()).toEqual(NARROW.split(" ").sort());
    expect(await liveRefreshTokensWith(userId, clientId, "responses:read")).toBe(0);
    // The client still holds the older chain, the token it rotated away included. Presenting either is
    // refused, and doesn't trip the provider's reuse detection, which would end the narrowed grant too.
    for (const stale of [rotated.body.refresh_token as string, wide.refresh_token]) {
      const after = await refresh(clientId, stale);
      expect(after.status).toBe(400);
      expect(after.body.error).toBe("invalid_grant");
      expect(after.body).not.toHaveProperty("access_token");
    }
    const kept = await refresh(clientId, narrow.refresh_token);
    expect(kept.status, JSON.stringify(kept.body)).toBe(200);
    expect((kept.body.scope as string).split(" ").sort()).toEqual(NARROW.split(" ").sort());
  });

  test("narrowing through update-consent revokes the tokens beyond it", async () => {
    const { cookie, userId } = await signIn();
    const clientId = await registerRevokeClient();
    const wide = await grant(cookie, clientId);
    const { id } = await consentOf(userId, clientId);

    const response = await handle("/oauth2/update-consent", {
      method: "POST",
      headers: { "content-type": "application/json", cookie, origin: ORIGIN },
      body: JSON.stringify({ id, update: { scopes: NARROW.split(" ") } }),
    });

    expect(response.status).toBe(200);
    expect(await liveTokens(userId, clientId)).toBe(0);
    expect((await refresh(clientId, wide.refresh_token)).body.error).toBe("invalid_grant");
  });

  test("narrowing revokes opaque access tokens beyond it, and narrowing to nothing ends every token", async () => {
    const { cookie, userId } = await signIn();
    const clientId = await registerRevokeClient();
    await grant(cookie, clientId);
    const { id } = await consentOf(userId, clientId);
    // MCP grants carry the resource, so they get JWTs and no access-token row. Opaque ones are looked up
    // by their value, not hashed by the code under test, so seeding them is a fair stand-in.
    const opaque = (scopes: string[]) =>
      prisma.oauthAccessToken.create({
        data: {
          token: randomBytes(16).toString("hex"),
          clientId,
          userId,
          scopes,
          createdAt: new Date(),
          expiresAt: new Date(Date.now() + 15 * 60_000),
        },
        select: { id: true },
      });
    const [wideAccess, narrowAccess] = [await opaque(SCOPE.split(" ")), await opaque(NARROW.split(" "))];
    const updateConsent = (scopes: string[]) =>
      handle("/oauth2/update-consent", {
        method: "POST",
        headers: { "content-type": "application/json", cookie, origin: ORIGIN },
        body: JSON.stringify({ id, update: { scopes } }),
      });
    const isRevoked = async (tokenId: string) =>
      (await prisma.oauthAccessToken.findUniqueOrThrow({ where: { id: tokenId } })).revoked !== null;

    expect((await updateConsent(NARROW.split(" "))).status).toBe(200);
    expect(await isRevoked(wideAccess.id)).toBe(true);
    expect(await isRevoked(narrowAccess.id)).toBe(false);

    expect((await updateConsent([])).status).toBe(200);
    expect(await isRevoked(narrowAccess.id)).toBe(true);
    expect(await liveTokens(userId, clientId)).toBe(0);
  });

  test("an opaque access token minted from an ended refresh token stays behind as revoked", async () => {
    const { cookie, userId } = await signIn();
    const clientId = await registerRevokeClient();
    await grant(cookie, clientId);
    const { id: consentId } = await consentOf(userId, clientId);
    const wideRefresh = await prisma.oauthRefreshToken.findFirstOrThrow({
      where: { userId, clientId, revoked: null },
      select: { id: true },
    });
    // Opaque access tokens carry the refresh token they were minted from; deleting that refresh token
    // would cascade to them. Seeded, as MCP grants only ever get JWTs.
    const linked = await prisma.oauthAccessToken.create({
      data: {
        token: randomBytes(16).toString("hex"),
        clientId,
        userId,
        scopes: NARROW.split(" "),
        refreshId: wideRefresh.id,
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 15 * 60_000),
      },
      select: { id: true },
    });

    const response = await handle("/oauth2/update-consent", {
      method: "POST",
      headers: { "content-type": "application/json", cookie, origin: ORIGIN },
      body: JSON.stringify({ id: consentId, update: { scopes: NARROW.split(" ") } }),
    });

    expect(response.status).toBe(200);
    expect(await prisma.oauthRefreshToken.count({ where: { id: wideRefresh.id } })).toBe(0);
    // Kept, as ENG-2499's revoke keeps them, rather than removed by the cascade.
    const after = await prisma.oauthAccessToken.findUnique({
      where: { id: linked.id },
      select: { revoked: true },
    });
    expect(after, "the access token row was removed by the cascade").not.toBeNull();
    expect(after?.revoked).toBeInstanceOf(Date);
  });

  test("a grant narrowed before this fix (consent narrowed, tokens live) is refused at its next refresh", async () => {
    const { cookie, userId } = await signIn();
    const clientId = await registerRevokeClient();
    const wide = await grant(cookie, clientId);
    // What a narrowed approval used to leave behind: the consent replaced, every token untouched.
    await prisma.oauthConsent.updateMany({
      where: { userId, clientId },
      data: { scopes: NARROW.split(" ") },
    });

    const after = await refresh(clientId, wide.refresh_token);

    expect(after.status).toBe(400);
    expect(after.body.error).toBe("invalid_grant");
    expect(after.body).not.toHaveProperty("access_token");
    // The refresh token the provider minted during that request is revoked along with the rest.
    expect(await liveTokens(userId, clientId)).toBe(0);
  });

  test("asking for fewer scopes on refresh doesn't rescue a token from before the narrowing", async () => {
    const { cookie, userId } = await signIn();
    const clientId = await registerRevokeClient();
    const wide = await grant(cookie, clientId);
    await prisma.oauthConsent.updateMany({
      where: { userId, clientId },
      data: { scopes: NARROW.split(" ") },
    });

    // Every scope asked for is inside the consent, but the token presented was minted beyond it.
    const after = await refresh(clientId, wide.refresh_token, NARROW);

    expect(after.status).toBe(400);
    expect(after.body.error).toBe("invalid_grant");
    // Including the narrower refresh token the provider minted for this request, which never left.
    expect(await liveTokens(userId, clientId)).toBe(0);
  });

  test("a refused pre-1.7 grant, which has no grant id, still loses the token minted for the refresh", async () => {
    const { cookie, userId } = await signIn();
    const clientId = await registerRevokeClient();
    const wide = await grant(cookie, clientId);
    // Grants from before Better Auth 1.7 carry no authorizationCodeId, and rotation keeps it that way.
    await prisma.oauthRefreshToken.updateMany({
      where: { userId, clientId },
      data: { authorizationCodeId: null },
    });
    await prisma.oauthConsent.updateMany({
      where: { userId, clientId },
      data: { scopes: NARROW.split(" ") },
    });

    const after = await refresh(clientId, wide.refresh_token, NARROW);

    expect(after.body.error).toBe("invalid_grant");
    // The narrower token the provider minted for this request is inside the consent, but never left.
    expect(await liveTokens(userId, clientId)).toBe(0);
  });

  test("with two consent rows from a racing first approval, narrowing either one is what counts", async () => {
    const { cookie, userId } = await signIn();
    const clientId = await registerRevokeClient();
    const wide = await grant(cookie, clientId);
    const first = await consentOf(userId, clientId);
    // Both rows list the wide scopes; the provider's own row is pushed back so the narrowing below is
    // unambiguously the newest write.
    const earlier = new Date(Date.now() - 60_000);
    await prisma.oauthConsent.update({ where: { id: first.id }, data: { updatedAt: earlier } });
    const second = await prisma.oauthConsent.create({
      data: { clientId, userId, scopes: SCOPE.split(" "), createdAt: earlier, updatedAt: earlier },
    });

    const response = await handle("/oauth2/update-consent", {
      method: "POST",
      headers: { "content-type": "application/json", cookie, origin: ORIGIN },
      body: JSON.stringify({ id: second.id, update: { scopes: NARROW.split(" ") } }),
    });

    expect(response.status).toBe(200);
    expect(await liveRefreshTokensWith(userId, clientId, "responses:read")).toBe(0);
    expect((await refresh(clientId, wide.refresh_token)).body.error).toBe("invalid_grant");
    // The stale wide row is gone, so /authorize can't find it and skip the consent screen.
    const consents = await prisma.oauthConsent.findMany({ where: { userId, clientId } });
    expect(consents.map((consent) => [consent.id, consent.scopes.sort()])).toEqual([
      [second.id, NARROW.split(" ").sort()],
    ]);
    const { target } = await authorize(cookie, clientId, SCOPE);
    expect(target.searchParams.get("code")).toBeNull();
    expect(target.pathname).toBe("/account/authorize");
  });

  test("a narrower child minted from a wide grant before the narrowing ends with its grant", async () => {
    const { cookie, userId } = await signIn();
    const clientId = await registerRevokeClient();
    const wide = await grant(cookie, clientId);
    // A refresh that asks for fewer scopes mints a child inside the narrowing to come.
    const child = await refresh(clientId, wide.refresh_token, NARROW);
    expect(child.status, JSON.stringify(child.body)).toBe(200);
    expect((child.body.scope as string).split(" ").sort()).toEqual(NARROW.split(" ").sort());
    const { id } = await consentOf(userId, clientId);

    await handle("/oauth2/update-consent", {
      method: "POST",
      headers: { "content-type": "application/json", cookie, origin: ORIGIN },
      body: JSON.stringify({ id, update: { scopes: NARROW.split(" ") } }),
    });

    expect(await liveTokens(userId, clientId)).toBe(0);
    expect((await refresh(clientId, child.body.refresh_token as string)).body.error).toBe("invalid_grant");
  });

  test("a child inside a narrowing made before this fix is refused while its grant reaches past it", async () => {
    const { cookie, userId } = await signIn();
    const clientId = await registerRevokeClient();
    const wide = await grant(cookie, clientId);
    const child = await refresh(clientId, wide.refresh_token, NARROW);
    expect(child.status, JSON.stringify(child.body)).toBe(200);
    // Narrowed with no consent hook to reconcile it: the wide parent row is still there, rotated.
    await prisma.oauthConsent.updateMany({
      where: { userId, clientId },
      data: { scopes: NARROW.split(" ") },
    });

    const after = await refresh(clientId, child.body.refresh_token as string);

    expect(after.status).toBe(400);
    expect(after.body.error).toBe("invalid_grant");
    expect(await liveTokens(userId, clientId)).toBe(0);
  });

  test("update-consent naming another user's consent leaves that user's tokens alone", async () => {
    const { cookie } = await signIn();
    const clientId = await registerRevokeClient();
    const stranger = await prisma.user.create({ data: { email: "stranger@example.com", name: "Stranger" } });
    const now = new Date();
    const theirs = await prisma.oauthConsent.create({
      data: { clientId, userId: stranger.id, scopes: SCOPE.split(" "), createdAt: now, updatedAt: now },
    });
    await prisma.oauthRefreshToken.create({
      data: {
        token: randomBytes(16).toString("hex"),
        clientId,
        userId: stranger.id,
        scopes: SCOPE.split(" "),
        createdAt: now,
        expiresAt: new Date(Date.now() + 15 * 60_000),
      },
    });

    const response = await handle("/oauth2/update-consent", {
      method: "POST",
      headers: { "content-type": "application/json", cookie, origin: ORIGIN },
      body: JSON.stringify({ id: theirs.id, update: { scopes: NARROW.split(" ") } }),
    });

    expect(response.status).toBe(401);
    expect(await liveTokens(stranger.id, clientId)).toBe(1);
  });

  test("narrowing one app leaves the user's other apps and other users' tokens alone", async () => {
    const { cookie, userId } = await signIn();
    const narrowed = await registerRevokeClient();
    const other = await registerRevokeClient();
    await grant(cookie, narrowed);
    const otherTokens = await grant(cookie, other);
    // Another user's wide grant for the narrowed client, as stored rows: they're never presented here.
    const stranger = await prisma.user.create({ data: { email: "stranger@example.com", name: "Stranger" } });
    const inAQuarterHour = new Date(Date.now() + 15 * 60_000);
    await prisma.oauthRefreshToken.create({
      data: {
        token: randomBytes(16).toString("hex"),
        clientId: narrowed,
        userId: stranger.id,
        scopes: SCOPE.split(" "),
        createdAt: new Date(),
        expiresAt: inAQuarterHour,
      },
    });
    await prisma.oauthAccessToken.create({
      data: {
        token: randomBytes(16).toString("hex"),
        clientId: narrowed,
        userId: stranger.id,
        scopes: SCOPE.split(" "),
        createdAt: new Date(),
        expiresAt: inAQuarterHour,
      },
    });
    const { id } = await consentOf(userId, narrowed);

    await handle("/oauth2/update-consent", {
      method: "POST",
      headers: { "content-type": "application/json", cookie, origin: ORIGIN },
      body: JSON.stringify({ id, update: { scopes: NARROW.split(" ") } }),
    });

    expect(await liveTokens(userId, narrowed)).toBe(0);
    expect(await liveTokens(stranger.id, narrowed)).toBe(2);
    expect((await refresh(other, otherTokens.refresh_token)).status).toBe(200);
  });

  test("a refresh racing an uncommitted narrowing waits for it and is refused", async () => {
    const { cookie, userId } = await signIn();
    const clientId = await registerRevokeClient();
    const wide = await grant(cookie, clientId);

    let settled = false;
    let raced: Promise<Awaited<ReturnType<typeof refresh>>> | undefined;
    // The narrowing's consent update holds the row lock while the refresh rotates, as the provider's own
    // update does between its write and its commit.
    await prisma.$transaction(
      async (tx) => {
        await tx.oauthConsent.updateMany({
          where: { userId, clientId },
          data: { scopes: NARROW.split(" ") },
        });
        raced = refresh(clientId, wide.refresh_token).finally(() => {
          settled = true;
        });
        await waitForRefreshToBlockOn(tx);
        expect(settled, "the refresh answered before the narrowing committed").toBe(false);
      },
      { timeout: 10_000 }
    );

    const after = await (raced as Promise<Awaited<ReturnType<typeof refresh>>>);
    expect(after.body.error).toBe("invalid_grant");
    expect(await liveTokens(userId, clientId)).toBe(0);
  });

  test("re-approving the same scopes, or more, leaves the older tokens working", async () => {
    const { cookie } = await signIn();
    const clientId = await registerRevokeClient();
    const first = await grant(cookie, clientId, { scope: NARROW });

    await grant(cookie, clientId, { prompt: "consent" });
    await grant(cookie, clientId, { prompt: "consent" });

    const after = await refresh(clientId, first.refresh_token);
    expect(after.status, JSON.stringify(after.body)).toBe(200);
  });
});
