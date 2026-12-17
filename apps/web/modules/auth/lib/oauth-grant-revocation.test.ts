import { APIError } from "better-auth/api";
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { logger } from "@formbricks/logger";
import {
  deleteMcpGrantRelationshipsBeforeCommit,
  reconcileMcpGrantRelationships,
  removeDeletedMcpGrantRelationships,
} from "@/lib/authzed/mcp-grant";
import { queueAuditEventBackground } from "@/modules/ee/audit-logs/lib/handler";
import { resolveMcpGrantSelection } from "@/modules/mcp/access-options";
import {
  MCP_GRANT_BEYOND_SCOPES_CODE,
  MCP_GRANT_NOT_SAVED_CODE,
  MCP_GRANT_SELECTION_UNAVAILABLE_CODE,
} from "./mcp-grant-consent-errors";
import {
  finishRevokedMcpGrants,
  revokeAllUserOAuthGrants,
  revokeMcpClient,
  revokeOAuthConsentBeforeHandler,
  revokeOAuthConsentGrant,
  revokeOAuthGrantsAfterPasswordReset,
} from "./mcp-grant-revocation";
import { snapshotConsentBeforeApprovalHandler } from "./oauth-consent-change";
import { readConsentPreimages } from "./oauth-consent-writes";
import { revokeTokensBeyondConsentAfterHandler } from "./oauth-grant-revocation";
import { requireOAuthConsentOnRefreshAfterHandler } from "./oauth-refresh-check";
import { markOAuthRevocation, readOAuthRevocationTime } from "./oauth-revocation-marker";

/**
 * The decisions each hook makes, against a mocked Prisma: refuse or let through, which consent rows it
 * writes, what it logs, and when it does nothing. What the raw SQL selects is not asserted here; whether
 * the queries end the right tokens, against a real database, the real provider and a concurrent refresh,
 * is `oauth-grant-revocation.integration.test.ts`.
 */
type TMockConsent = { id: string; clientId: string; scopes: string[]; updatedAt: Date; skipConsent: boolean };

const mocks = vi.hoisted(() => ({
  getSessionFromCtx: vi.fn(),
  getOAuthProviderState: vi.fn(),
  verifyOAuthQueryParams: vi.fn(),
  /** Better Auth's per-request state, which carries the consent snapshot from the before-hook. */
  requestState: new Map<object, unknown>(),
  calls: [] as string[],
  /** The order the locks and SpiceDB calls ran in. */
  sequence: [] as string[],
  /** The consent rows the locking read returns. */
  consents: [] as TMockConsent[],
  /** The consent writes the adapter recorded for this request, as `id@updatedAt`. */
  ownWrites: new Set<string>(),
  /** Whether the presented token's grant holds a token beyond the consent. */
  grantBeyond: false,
  /** The grant rows a lock on `McpGrant` finds; `tx.mcpGrant.findMany` returns what a delete reads. */
  grantRows: [] as Record<string, unknown>[],
  tx: {
    // Where a grant's audit entries are filed, read in the transaction (the user's organizations); none here.
    membership: {
      findMany: vi.fn(() => Promise.resolve([] as { userId: string; organizationId: string }[])),
    },
    workspace: { findMany: () => Promise.resolve([]) },
    oauthConsent: { findFirst: vi.fn(), deleteMany: vi.fn(), update: vi.fn() },
    oauthClient: { findUnique: vi.fn() },
    oauthRefreshToken: { updateMany: vi.fn() },
    oauthAccessToken: { updateMany: vi.fn() },
    mcpGrant: {
      findUnique: vi.fn(),
      findUniqueOrThrow: vi.fn(),
      findMany: vi.fn(),
      deleteMany: vi.fn(),
      upsert: vi.fn(),
    },
    mcpGrantOrganization: { deleteMany: vi.fn(), createMany: vi.fn() },
    mcpGrantWorkspace: { deleteMany: vi.fn(), createMany: vi.fn() },
    $queryRaw: vi.fn(),
    $executeRaw: vi.fn(),
  },
}));

vi.mock("better-auth/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("better-auth/api")>()),
  getSessionFromCtx: mocks.getSessionFromCtx,
}));
vi.mock("@better-auth/oauth-provider", () => ({
  getOAuthProviderState: mocks.getOAuthProviderState,
  verifyOAuthQueryParams: mocks.verifyOAuthQueryParams,
}));
vi.mock("@better-auth/core/context", () => ({
  defineRequestState: (init: () => unknown) => {
    const ref = {};
    return {
      get: () => Promise.try(() => (mocks.requestState.has(ref) ? mocks.requestState.get(ref) : init())),
      set: (value: unknown) => {
        mocks.requestState.set(ref, value);
        return Promise.resolve();
      },
    };
  },
}));
// Which rows this request wrote, as the adapter recorded them (`oauth-consent-writes.ts`, tested on its own):
// by exact id and stamp, as a test names them with `ownRow`.
vi.mock("./oauth-consent-writes", () => ({
  readOwnConsentWriteCheck: () =>
    Promise.resolve((consent: { id: string; updatedAt: Date }) =>
      mocks.ownWrites.has(`${consent.id}@${consent.updatedAt.getTime()}`)
    ),
  // What the provider's writes replaced: nothing unless a test says so, so the snapshot decides.
  readConsentPreimages: vi.fn(() => Promise.resolve({ replaced: [], createdIds: new Set<string>() })),
}));
vi.mock("@formbricks/database", () => ({
  prisma: {
    $transaction: vi.fn((run: (tx: typeof mocks.tx) => unknown) => run(mocks.tx)),
    oauthRefreshToken: { findUnique: vi.fn() },
    oauthConsent: { findFirst: vi.fn(), findMany: vi.fn() },
    mcpGrant: { findUnique: vi.fn() },
    // Where a grant's audit entries are filed (the user's organizations); none here.
    membership: { findMany: () => Promise.resolve([]) },
    workspace: { findMany: () => Promise.resolve([]) },
  },
}));
vi.mock("@formbricks/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("./mcp-oauth-provider-options", () => ({
  MCP_OAUTH_CODE_EXPIRES_IN_SECONDS: 600,
  MCP_OAUTH_REFRESH_TOKEN_PREFIX: "fbor_",
}));
vi.mock("./oauth-revocation-marker", async (importOriginal) => ({
  // The skew rule is the real one; the mark itself is a test's to set.
  isIssuedBeforeRevocation: (await importOriginal<typeof import("./oauth-revocation-marker")>())
    .isIssuedBeforeRevocation,
  markOAuthRevocation: vi.fn(),
  readOAuthRevocationTime: vi.fn(() => Promise.resolve(null)),
}));
vi.mock("@/modules/ee/audit-logs/lib/handler", () => ({ queueAuditEventBackground: vi.fn() }));
vi.mock("@/lib/authzed/mcp-grant", () => ({
  deleteMcpGrantRelationshipsBeforeCommit: vi.fn(),
  reconcileMcpGrantRelationships: vi.fn(),
  removeDeletedMcpGrantRelationships: vi.fn(),
}));
vi.mock("@/modules/mcp/access-options", () => ({
  resolveMcpGrantSelection: vi.fn(),
  readMcpGrantReadableWorkspaceIds: vi.fn(() => Promise.resolve(new Set())),
}));

/** A stored grant row with Only selected organizations, so its audit entries need no lookup. */
const ORG_GRANT = {
  id: "grant-1",
  userId: "user-1",
  clientId: "client-1",
  access: "organizations",
  permissions: {},
  organizations: [{ organizationId: "org-1" }],
  workspaces: [],
};

type TCtx = Parameters<typeof revokeOAuthConsentBeforeHandler>[0];
const ctx = (path: string, body: unknown, returned?: unknown): TCtx =>
  ({ path, body, context: { returned } }) as unknown as TCtx;

const expectApiError = async (promise: Promise<unknown>, status: string, error?: string) => {
  const thrown = await promise.then(
    () => null,
    (e: unknown) => e
  );
  expect(thrown).toBeInstanceOf(APIError);
  expect((thrown as APIError).status).toBe(status);
  if (error) expect((thrown as APIError).body).toMatchObject({ error });
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.calls.length = 0;
  mocks.sequence.length = 0;
  mocks.requestState.clear();
  mocks.verifyOAuthQueryParams.mockResolvedValue(true);
  mocks.tx.oauthConsent.deleteMany.mockImplementation(() => {
    mocks.calls.push("delete consent");
    return Promise.resolve({ count: 1 });
  });
  mocks.tx.oauthRefreshToken.updateMany.mockImplementation(() => {
    mocks.calls.push("revoke refresh tokens");
    return Promise.resolve({ count: 2 });
  });
  mocks.tx.oauthAccessToken.updateMany.mockImplementation(() => {
    mocks.calls.push("revoke access tokens");
    return Promise.resolve({ count: 0 });
  });
  mocks.consents = [];
  mocks.ownWrites.clear();
  mocks.grantBeyond = false;
  mocks.grantRows = [];
  mocks.tx.oauthClient.findUnique.mockImplementation(() =>
    Promise.resolve({
      skipConsent: mocks.consents[0]?.skipConsent ?? false,
    })
  );
  mocks.tx.mcpGrant.findUniqueOrThrow.mockImplementation(({ where }: { where: { id: string } }) =>
    Promise.resolve(mocks.grantRows.find((row) => row.id === where.id))
  );
  vi.mocked(deleteMcpGrantRelationshipsBeforeCommit).mockImplementation(() => {
    mocks.sequence.push("delete relationships");
    return Promise.resolve();
  });
  // The connection has a grant (ENG-7149) unless a test says otherwise; saving one returns what it saved.
  mocks.tx.mcpGrant.findUnique.mockResolvedValue({ id: "grant-1" });
  mocks.tx.mcpGrant.findMany.mockResolvedValue([]);
  mocks.tx.mcpGrant.deleteMany.mockImplementation(() => {
    mocks.calls.push("delete grant");
    return Promise.resolve({ count: 1 });
  });
  mocks.tx.mcpGrant.upsert.mockImplementation(({ create }: { create: Record<string, unknown> }) => {
    mocks.calls.push("save grant");
    return Promise.resolve({ id: "grant-1", ...create });
  });
  // Two raw reads steer a decision, the consent rows and the grant check; the token queries find nothing.
  mocks.tx.$queryRaw.mockImplementation((sql: TemplateStringsArray, ...values: unknown[]) => {
    const text = sql.join("?");
    // The consent read only finds the rows of the client or consent it was asked for.
    if (text.includes(`FROM "oauthConsent" c`)) {
      mocks.sequence.push("lock consents");
      // By client id, or, for update-consent, through the client of the consent it names.
      const asked = flattenSqlValues(values);
      const named = mocks.consents.find((row) => asked.includes(row.id));
      const clientId =
        named?.clientId ?? mocks.consents.find((row) => asked.includes(row.clientId))?.clientId;
      return Promise.resolve(mocks.consents.filter((row) => row.clientId === clientId));
    }
    if (text.includes(`FROM "User"`)) {
      // The user's row: `FOR KEY SHARE` for a grant write, `FOR UPDATE` for a revocation.
      mocks.sequence.push(text.includes("FOR UPDATE") ? "lock user" : "share user");
      return Promise.resolve([]);
    }
    if (text.includes("EXISTS")) return Promise.resolve([{ beyond: mocks.grantBeyond }]);
    if (text.includes(`FROM "McpGrant"`)) {
      mocks.sequence.push(text.includes("FOR SHARE") ? "share grant" : "lock grant");
      return Promise.resolve(mocks.grantRows.map(({ id }) => ({ id })));
    }
    return Promise.resolve([]);
  });
  mocks.tx.$executeRaw.mockResolvedValue(0);
});

/** A raw query's bound values, with nested `Prisma.sql` fragments' values flattened in. */
const flattenSqlValues = (values: unknown[]): unknown[] =>
  values.flatMap((value) =>
    value && typeof value === "object" && "values" in value
      ? flattenSqlValues((value as { values: unknown[] }).values)
      : [value]
  );

/** The start of the current second, as the provider stamps a consent row it has just written. */
const thisSecond = (): Date => new Date(Math.floor(Date.now() / 1000) * 1000);

/** A consent row as the locking read returns it. */
const consentRow = (id: string, scopes: string[], updatedAt: Date, skipConsent = false): TMockConsent => ({
  id,
  clientId: "client-1",
  scopes,
  updatedAt,
  skipConsent,
});
/** A consent row this request wrote: the adapter recorded its write. */
const ownRow = (...args: Parameters<typeof consentRow>): TMockConsent => {
  const row = consentRow(...args);
  mocks.ownWrites.add(`${row.id}@${row.updatedAt.getTime()}`);
  return row;
};

/** Whether the hook went on to end tokens beyond the consent (the raw writes; which rows is SQL's job). */
const endedTokensBeyondConsent = (): boolean => mocks.tx.$executeRaw.mock.calls.length > 0;

describe("revokeOAuthConsentGrant", () => {
  test("deletes the client's grant, then its consents, then revokes its tokens, scoped to the user", async () => {
    vi.mocked(prisma.oauthConsent.findFirst).mockResolvedValue({ clientId: "client-1" } as never);
    mocks.grantRows = [ORG_GRANT];
    mocks.tx.mcpGrant.findMany.mockResolvedValue([ORG_GRANT]);

    const result = await revokeOAuthConsentGrant({ userId: "user-1", consentId: "consent-1" });

    expect(result).toEqual({
      consentsDeleted: 1,
      refreshTokensRevoked: 2,
      accessTokensRevoked: 0,
      grants: [
        expect.objectContaining({ id: "grant-1", access: "organizations", organizationIds: ["org-1"] }),
      ],
      // Prepared in the revoking transaction, from the organizations the grant reached as it ended.
      grantAudits: [
        expect.objectContaining({
          action: "deleted",
          before: expect.objectContaining({ id: "grant-1" }),
          after: null,
          organizationIds: ["org-1"],
        }),
      ],
    });
    expect(prisma.oauthConsent.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "consent-1", userId: "user-1" } })
    );
    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1" },
    });
    for (const model of [mocks.tx.oauthRefreshToken, mocks.tx.oauthAccessToken]) {
      expect(model.updateMany).toHaveBeenCalledWith({
        where: { userId: "user-1", clientId: "client-1", revoked: null },
        data: { revoked: expect.any(Date) },
      });
    }
    // A reconciling pass can hold the grant row for 30 s: Revoke waits that out rather than fail.
    expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 35_000 });
    // Grant first, the order every path that locks both takes; then the consent delete, which takes the
    // row locks a racing refresh's FOR SHARE read waits on, before the tokens.
    expect(mocks.calls).toEqual([
      "delete grant",
      "delete consent",
      "revoke refresh tokens",
      "revoke access tokens",
    ]);
    expect(mocks.sequence).toEqual(["lock user", "lock grant", "lock consents"]);
    // No SpiceDB call before the commit; the relationships go after it.
    expect(deleteMcpGrantRelationshipsBeforeCommit).not.toHaveBeenCalled();
    expect(removeDeletedMcpGrantRelationships).toHaveBeenCalledWith([
      expect.objectContaining({ id: "grant-1" }),
    ]);
    expect(reconcileMcpGrantRelationships).not.toHaveBeenCalled();
  });

  test("returns null and writes nothing for a consent the user doesn't own", async () => {
    vi.mocked(prisma.oauthConsent.findFirst).mockResolvedValue(null);

    expect(await revokeOAuthConsentGrant({ userId: "user-1", consentId: "someone-elses" })).toBeNull();
    expect(mocks.calls).toEqual([]);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe("revokeMcpClient", () => {
  test("revokes a skipConsent client, which has a grant and no consent", async () => {
    mocks.grantRows = [ORG_GRANT];
    mocks.tx.mcpGrant.findMany.mockResolvedValue([ORG_GRANT]);
    mocks.tx.oauthConsent.deleteMany.mockResolvedValue({ count: 0 });

    const result = await revokeMcpClient({ userId: "user-1", clientId: "client-1" });

    expect(result).toMatchObject({
      consentsDeleted: 0,
      grants: [expect.objectContaining({ id: "grant-1" })],
    });
    // Its pending sign-in codes are marked before the transaction that ends the rest.
    expect(markOAuthRevocation).toHaveBeenCalledWith({ userId: "user-1", clientId: "client-1" });
    expect(vi.mocked(markOAuthRevocation).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(prisma.$transaction).mock.invocationCallOrder[0]
    );
    expect(mocks.tx.oauthRefreshToken.updateMany).toHaveBeenCalled();
    expect(removeDeletedMcpGrantRelationships).toHaveBeenCalledTimes(1);
  });

  test("returns null for a client the user has neither a grant nor a consent for", async () => {
    mocks.tx.oauthConsent.deleteMany.mockResolvedValue({ count: 0 });

    await expect(revokeMcpClient({ userId: "user-1", clientId: "someone-elses" })).resolves.toBeNull();
    expect(removeDeletedMcpGrantRelationships).not.toHaveBeenCalled();
  });

  test("still answers once committed when removing the relationships fails", async () => {
    mocks.grantRows = [ORG_GRANT];
    mocks.tx.mcpGrant.findMany.mockResolvedValue([ORG_GRANT]);
    vi.mocked(removeDeletedMcpGrantRelationships).mockRejectedValue(new Error("spicedb down"));

    await expect(revokeMcpClient({ userId: "user-1", clientId: "client-1" })).resolves.toMatchObject({
      grants: [expect.objectContaining({ id: "grant-1" })],
    });
  });
});

describe("revokeOAuthConsentBeforeHandler", () => {
  test("leaves every other path to Better Auth", async () => {
    expect(await revokeOAuthConsentBeforeHandler(ctx("/oauth2/token", {}))).toBeUndefined();
    expect(mocks.getSessionFromCtx).not.toHaveBeenCalled();
  });

  test("refuses without a session", async () => {
    mocks.getSessionFromCtx.mockResolvedValue(null);

    await expectApiError(
      revokeOAuthConsentBeforeHandler(ctx("/oauth2/delete-consent", { id: "c" })),
      "UNAUTHORIZED"
    );
  });

  test.each([{}, { id: "" }, { id: 42 }])("answers 404 for a missing or malformed id: %j", async (body) => {
    mocks.getSessionFromCtx.mockResolvedValue({ user: { id: "user-1" } });

    await expectApiError(revokeOAuthConsentBeforeHandler(ctx("/oauth2/delete-consent", body)), "NOT_FOUND");
    expect(prisma.oauthConsent.findFirst).not.toHaveBeenCalled();
  });

  test("answers 404 when the consent isn't the caller's", async () => {
    mocks.getSessionFromCtx.mockResolvedValue({ user: { id: "user-1" } });
    vi.mocked(prisma.oauthConsent.findFirst).mockResolvedValue(null);

    await expectApiError(
      revokeOAuthConsentBeforeHandler(ctx("/oauth2/delete-consent", { id: "consent-1" })),
      "NOT_FOUND"
    );
  });

  test("revokes and short-circuits the upstream endpoint", async () => {
    mocks.getSessionFromCtx.mockResolvedValue({ user: { id: "user-1" } });
    vi.mocked(prisma.oauthConsent.findFirst).mockResolvedValue({ clientId: "client-1" } as never);

    expect(await revokeOAuthConsentBeforeHandler(ctx("/oauth2/delete-consent", { id: "consent-1" }))).toEqual(
      {
        success: true,
      }
    );
    expect(mocks.calls).toContain("revoke refresh tokens");
  });
});

describe("requireOAuthConsentOnRefreshAfterHandler", () => {
  const WIDE = ["surveys:read", "responses:read", "offline_access"];
  const refreshCtx = (refreshToken: unknown = "fbor_raw-token", returned: unknown = { access_token: "a" }) =>
    ctx("/oauth2/token", { grant_type: "refresh_token", refresh_token: refreshToken }, returned);
  const storedRow = (skipConsent = false) => ({
    userId: "user-1",
    clientId: "client-1",
    scopes: WIDE,
    authorizationCodeId: "code-1" as string | null,
    rotatedAt: new Date("2026-10-08T10:00:00Z"),
    sessionId: "session-1",
    createdAt: new Date("2026-10-08T10:00:00Z"),
    client: { skipConsent, scopes: WIDE },
  });
  /** Consent rows newest first, each a second older than the one before. */
  const consentWith = (...scopes: string[][]) => {
    mocks.consents = scopes.map((consentScopes, i) =>
      consentRow(`consent-${i}`, consentScopes, new Date(Date.UTC(2026, 9, 8, 10, 0, 59 - i)))
    );
  };

  beforeEach(() => {
    // The client has a grant unless a test says otherwise.
    mocks.grantRows = [ORG_GRANT];
  });

  // The grant before the consent rows, the order every path that locks both takes (ADR-0041). `FOR
  // SHARE`, so refreshes don't wait on each other, but a revoke or a save waits on them.
  test("locks the grant FOR SHARE before it locks any consent row", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith(WIDE);

    await expect(requireOAuthConsentOnRefreshAfterHandler(refreshCtx())).resolves.toBeUndefined();
    expect(mocks.sequence).toEqual(["share user", "share grant", "lock consents"]);
  });

  test.each([
    ["another path", ctx("/oauth2/consent", { grant_type: "refresh_token", refresh_token: "fbor_x" })],
    ["another grant", ctx("/oauth2/token", { grant_type: "authorization_code", code: "c" })],
    ["no refresh token", ctx("/oauth2/token", { grant_type: "refresh_token" })],
    ["a refresh upstream already refused", refreshCtx("fbor_x", new APIError("BAD_REQUEST"))],
  ])("does nothing for %s", async (_label, hookCtx) => {
    await requireOAuthConsentOnRefreshAfterHandler(hookCtx);
    expect(prisma.oauthRefreshToken.findUnique).not.toHaveBeenCalled();
  });

  test("looks the presented token up by the provider's stored hash", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith(WIDE);

    await requireOAuthConsentOnRefreshAfterHandler(refreshCtx());

    const hash = createHash("sha256").update("raw-token").digest("base64url");
    expect(prisma.oauthRefreshToken.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { token: hash } })
    );
  });

  test("lets the refresh through while the consent covers the token's scopes", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith([...WIDE, "workflows:read"]);

    await expect(requireOAuthConsentOnRefreshAfterHandler(refreshCtx())).resolves.toBeUndefined();
    expect(mocks.calls).toEqual([]);
    expect(endedTokensBeyondConsent()).toBe(false);
  });

  test("bounds the token by the newest consent row when a race left two", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    // The older row still has the wide scopes; the newer one, the user's latest decision, doesn't.
    consentWith(["surveys:read", "offline_access"], WIDE);

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
  });

  test("revokes the grant and refuses the refresh once the consent is gone", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith();

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
    expect(mocks.calls).toEqual(["revoke refresh tokens", "revoke access tokens"]);
  });

  test("ends the tokens beyond a narrowed consent, and the presented grant, and refuses the refresh", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith(["surveys:read", "offline_access"]);

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
    expect(endedTokensBeyondConsent()).toBe(true);
    // Only a full revoke touches every token the client holds; a narrowing leaves the rest alone.
    expect(mocks.tx.oauthRefreshToken.updateMany).not.toHaveBeenCalled();
  });

  test("bounds the token by the newest row even when an older duplicate is narrower", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    // The newest row, the user's latest decision, re-approved the wide scopes.
    consentWith(WIDE, ["surveys:read", "offline_access"]);

    await expect(requireOAuthConsentOnRefreshAfterHandler(refreshCtx())).resolves.toBeUndefined();
    expect(mocks.calls).toEqual([]);
    expect(endedTokensBeyondConsent()).toBe(false);
  });

  test("picks the newest row by its timestamp, not by the order the rows come back in", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith(["surveys:read", "offline_access"], WIDE);
    mocks.consents.reverse();

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
  });

  test("bounds the token by what every row allows when the newest rows were written in the same second", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    const sameSecond = new Date("2026-10-08T10:00:59Z");
    mocks.consents = [
      consentRow("consent-0", WIDE, sameSecond),
      consentRow("consent-1", ["surveys:read", "offline_access"], sameSecond),
    ];

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
  });

  test("refuses a covered token whose grant holds another token beyond the consent", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue({
      ...storedRow(),
      scopes: ["surveys:read", "offline_access"],
    } as never);
    consentWith(["surveys:read", "offline_access"]);
    mocks.grantBeyond = true;

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
    expect(endedTokensBeyondConsent()).toBe(true);
  });

  test("lets a covered token through when its whole grant fits the consent", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue({
      ...storedRow(),
      scopes: ["surveys:read", "offline_access"],
    } as never);
    consentWith(["surveys:read", "offline_access"]);

    await expect(requireOAuthConsentOnRefreshAfterHandler(refreshCtx())).resolves.toBeUndefined();
    expect(endedTokensBeyondConsent()).toBe(false);
  });

  test("lets a skipConsent client, which never has a consent row, refresh while it has a grant", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow(true) as never);

    await expect(requireOAuthConsentOnRefreshAfterHandler(refreshCtx())).resolves.toBeUndefined();
    expect(mocks.sequence).toEqual(["share user", "share grant"]);
    expect(mocks.calls).toEqual([]);
  });

  // Revoke deleted it, or a previous release connected the client: the refresh may have rotated before a
  // Revoke and inserted its token after it, so nothing the client holds may stay live.
  test("refuses a skipConsent client's refresh without a grant, and revokes its tokens", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow(true) as never);
    mocks.grantRows = [];

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
    expect(mocks.sequence).toEqual(["share user", "share grant"]);
    expect(mocks.calls).toEqual(["revoke refresh tokens", "revoke access tokens"]);
  });

  // A client that asked for no MCP scope was given no grant: its refresh checks the consent alone.
  test.each([
    ["a consented client", false],
    ["a skipConsent client", true],
  ])("lets %s with no MCP scope refresh without a grant", async (_label, skipConsent) => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue({
      ...storedRow(skipConsent),
      scopes: ["openid", "offline_access"],
    } as never);
    consentWith(["openid", "offline_access"]);
    mocks.grantRows = [];

    await expect(requireOAuthConsentOnRefreshAfterHandler(refreshCtx())).resolves.toBeUndefined();
    expect(mocks.sequence).not.toContain("share grant");
    expect(mocks.calls).toEqual([]);
  });

  // A skipConsent client with no MCP scope has neither a grant nor a consent: the user's row orders its
  // refresh against a Revoke, and a Revoke's mark covering the presented token ends what the refresh issued.
  test("refuses an identity-only skipConsent refresh a Revoke covers, under the user's row", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue({
      ...storedRow(true),
      scopes: ["openid", "offline_access"],
    } as never);
    vi.mocked(readOAuthRevocationTime).mockResolvedValue(new Date("2026-10-08T10:00:01Z").getTime());

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
    expect(mocks.sequence).toEqual(["share user"]);
    expect(mocks.calls).toEqual(["revoke refresh tokens", "revoke access tokens"]);
    // The user's row can be held by a Revoke (of any client) waiting behind a reconciling pass for 30 s:
    // on the default 20 s budget this refresh would fail after rotating, losing this client's token.
    expect(prisma.$transaction).toHaveBeenLastCalledWith(expect.any(Function), { timeout: 35_000 });
  });

  // A Revoke whose token update missed the presented token (it rotated meanwhile), then a new approval: the
  // grant and consent pass, and only the mark tells the token was revoked. Its chain ends, not the client's
  // other tokens, which may be the new approval's.
  test.each([
    ["a consented client", false],
    ["a skipConsent client", true],
  ])(
    "refuses %s's refresh a Revoke covers, though a grant stands, and ends that token's chain",
    async (_label, skipConsent) => {
      vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow(skipConsent) as never);
      consentWith(WIDE);
      vi.mocked(readOAuthRevocationTime).mockResolvedValue(new Date("2026-10-08T10:00:01Z").getTime());

      await expectApiError(
        requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
        "BAD_REQUEST",
        "invalid_grant"
      );
      expect(mocks.sequence[0]).toBe("share user");
      expect(endedTokensBeyondConsent()).toBe(true);
      expect(mocks.calls).not.toContain("revoke refresh tokens");
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ reason: "token_revoked" }),
        "OAuth refresh refused: its consent or grant no longer covers it"
      );
    }
  );

  test("lets a token issued after the last Revoke, beyond the clock skew, refresh", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith(WIDE);
    vi.mocked(readOAuthRevocationTime).mockResolvedValue(new Date("2026-10-08T09:59:54Z").getTime());

    await expect(requireOAuthConsentOnRefreshAfterHandler(refreshCtx())).resolves.toBeUndefined();
    expect(endedTokensBeyondConsent()).toBe(false);
  });

  test.each([
    ["a token without the provider's prefix", "raw-token"],
    ["a token that matches no stored row", "fbor_unknown"],
  ])("fails closed on %s", async (_label, token) => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(null);

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx(token)),
      "BAD_REQUEST",
      "invalid_grant"
    );
  });

  test("ends a grantless client's consent and tokens, never locking the grant after them, and refuses", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith(WIDE);
    mocks.grantRows = [];
    mocks.tx.mcpGrant.findUnique.mockResolvedValue(null);

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
    // Read again once the consent rows are locked, without a lock: no grant can appear while they're held.
    expect(mocks.tx.mcpGrant.findUnique).toHaveBeenCalledTimes(1);
    expect(mocks.sequence).toEqual(["share user", "share grant", "lock consents"]);
    expect(mocks.calls).toEqual(["delete consent", "revoke refresh tokens", "revoke access tokens"]);
    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1" },
    });
    // There was no grant, so nothing to remove from SpiceDB or to audit.
    expect(mocks.tx.mcpGrant.deleteMany).not.toHaveBeenCalled();
    expect(removeDeletedMcpGrantRelationships).not.toHaveBeenCalled();
    expect(queueAuditEventBackground).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "grant_missing", consentsDeleted: 1 }),
      expect.any(String)
    );
  });

  test("lets the refresh through when an approval saved the grant while the consent rows were locked", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith(WIDE);
    mocks.grantRows = [];
    mocks.tx.mcpGrant.findUnique.mockResolvedValue({ id: "grant-1" });

    await expect(requireOAuthConsentOnRefreshAfterHandler(refreshCtx())).resolves.toBeUndefined();
    expect(mocks.calls).toEqual([]);
  });

  test("treats a grantless refresh with no consent row left as a revoked consent", async () => {
    vi.mocked(prisma.oauthRefreshToken.findUnique).mockResolvedValue(storedRow() as never);
    consentWith();
    mocks.grantRows = [];

    await expectApiError(
      requireOAuthConsentOnRefreshAfterHandler(refreshCtx()),
      "BAD_REQUEST",
      "invalid_grant"
    );
    // No grant re-read and no consent delete: there is nothing to end but the tokens.
    expect(mocks.tx.mcpGrant.findUnique).not.toHaveBeenCalled();
    expect(mocks.calls).toEqual(["revoke refresh tokens", "revoke access tokens"]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: "consent_revoked" }),
      expect.any(String)
    );
  });
});

describe("revokeAllUserOAuthGrants", () => {
  test("deletes grants, then consents, then revokes tokens, returning each grant ready to audit", async () => {
    mocks.grantRows = [ORG_GRANT];
    mocks.tx.mcpGrant.findMany.mockResolvedValue([ORG_GRANT]);

    const result = await revokeAllUserOAuthGrants(mocks.tx as never, "user-1");

    expect(markOAuthRevocation).toHaveBeenCalledWith({ userId: "user-1" });
    expect(mocks.calls).toEqual([
      "delete grant",
      "delete consent",
      "revoke access tokens",
      "revoke refresh tokens",
    ]);
    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({ where: { userId: "user-1" } });
    expect(result).toMatchObject({ consentsDeleted: 1, grantsDeleted: 1 });
    expect(result.grantAudits).toEqual([
      {
        action: "deleted",
        before: expect.objectContaining({ id: "grant-1", access: "organizations" }),
        after: null,
        organizationIds: ["org-1"],
        workspaceOrganizationIds: {},
      },
    ]);
    // SpiceDB and audits are the caller's job once it commits.
    expect(deleteMcpGrantRelationshipsBeforeCommit).not.toHaveBeenCalled();
    expect(removeDeletedMcpGrantRelationships).not.toHaveBeenCalled();
    expect(queueAuditEventBackground).not.toHaveBeenCalled();
  });
});

describe("finishRevokedMcpGrants", () => {
  const record = {
    action: "deleted" as const,
    before: {
      id: "grant-1",
      userId: "user-1",
      clientId: "client-1",
      permissions: {},
      access: "all" as const,
    },
    after: null,
    organizationIds: ["org-1"],
    workspaceOrganizationIds: {},
  };

  test("removes the grants' relationships and audits them by the system", async () => {
    await finishRevokedMcpGrants([record]);

    expect(removeDeletedMcpGrantRelationships).toHaveBeenCalledWith([record.before]);
    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "system", organizationId: "org-1", action: "deleted" })
    );
  });

  // A member removed or a role changed by an owner: the entries name the owner, not the system.
  test("audits them by the user who caused them, when there is one", async () => {
    await finishRevokedMcpGrants([record], { actorUserId: "owner-1" });

    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "owner-1", userType: "user", organizationId: "org-1" })
    );
  });
});

describe("revokeOAuthConsentBeforeHandler audit", () => {
  test("audits each grant the revoke deleted, as the signed-in user", async () => {
    mocks.getSessionFromCtx.mockResolvedValue({ user: { id: "user-1" } });
    vi.mocked(prisma.oauthConsent.findFirst).mockResolvedValue({ clientId: "client-1" } as never);
    mocks.grantRows = [ORG_GRANT];
    mocks.tx.mcpGrant.findMany.mockResolvedValue([ORG_GRANT]);

    await revokeOAuthConsentBeforeHandler(ctx("/oauth2/delete-consent", { id: "consent-1" }));

    expect(queueAuditEventBackground).toHaveBeenCalledTimes(1);
    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "deleted",
        targetId: "grant-1",
        organizationId: "org-1",
        userId: "user-1",
        userType: "user",
        newObject: expect.objectContaining({ after: null }),
      })
    );
  });
});

describe("revokeTokensBeyondConsentAfterHandler", () => {
  const NARROW = ["surveys:read", "offline_access"];
  const oauthQuery = new URLSearchParams({
    client_id: "client-1",
    scope: NARROW.join(" "),
    sig: "s",
  }).toString();
  const approve = (returned: unknown = { redirect: true, url: "https://client/cb" }) =>
    ctx("/oauth2/consent", { accept: true, oauth_query: oauthQuery }, returned);

  beforeEach(() => {
    mocks.getSessionFromCtx.mockResolvedValue({ user: { id: "user-1" } });
    mocks.getOAuthProviderState.mockResolvedValue({ query: oauthQuery });
    mocks.consents = [ownRow("consent-1", NARROW, new Date("2026-10-08T10:00:00Z"))];
  });

  test.each([
    ["another path", ctx("/oauth2/token", { accept: true, oauth_query: oauthQuery })],
    ["a denied approval", ctx("/oauth2/consent", { accept: false, oauth_query: oauthQuery })],
    ["an update-consent without an id", ctx("/oauth2/update-consent", { update: { scopes: NARROW } })],
  ])("does nothing for %s", async (_label, hookCtx) => {
    await revokeTokensBeyondConsentAfterHandler(hookCtx);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("does nothing when the provider holds no authorization request", async () => {
    mocks.getOAuthProviderState.mockResolvedValue(null);

    await revokeTokensBeyondConsentAfterHandler(approve());
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("reads the client from the provider's request state, not the request body", async () => {
    await revokeTokensBeyondConsentAfterHandler(ctx("/oauth2/consent", { accept: true }));

    expect(endedTokensBeyondConsent()).toBe(true);
  });

  test("reconciles only the client the provider's state names", async () => {
    mocks.getOAuthProviderState.mockResolvedValue({
      query: new URLSearchParams({ client_id: "another-client", scope: NARROW.join(" ") }).toString(),
    });

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(endedTokensBeyondConsent()).toBe(false);
  });

  test("does nothing without a session", async () => {
    mocks.getSessionFromCtx.mockResolvedValue(null);

    await revokeTokensBeyondConsentAfterHandler(approve());
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("ends the approved client's tokens beyond the stored consent", async () => {
    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(endedTokensBeyondConsent()).toBe(true);
    // A single consent row: nothing to fold.
    expect(mocks.tx.oauthConsent.deleteMany).not.toHaveBeenCalled();
  });

  // A chosen grant the consent's scopes leave nothing of would connect a client that can do nothing.
  test("refuses a grant the client's scopes leave nothing of, with a 400, and saves nothing", async () => {
    const thrown = await revokeTokensBeyondConsentAfterHandler(
      ctx(
        "/oauth2/consent",
        { accept: true, oauth_query: oauthQuery, mcp_grant: { permissions: { workflows: "read" } } },
        { redirect: true, url: "https://client/cb" }
      )
    ).catch((error: unknown) => error);

    expect((thrown as APIError).statusCode).toBe(400);
    expect((thrown as APIError).body).toMatchObject({
      error: "invalid_request",
      code: MCP_GRANT_BEYOND_SCOPES_CODE,
    });
    expect(mocks.tx.mcpGrant.upsert).not.toHaveBeenCalled();
  });

  // A client that asked for no MCP scope could do nothing with a grant: none is stored.
  test("stores no grant for an approval whose scopes map to no MCP permission", async () => {
    mocks.consents = [
      consentRow("consent-1", ["openid", "offline_access"], new Date("2026-10-08T10:00:00Z")),
    ];

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(mocks.tx.mcpGrant.upsert).not.toHaveBeenCalled();
  });

  // Audited from what the approval's transaction read (the user's organizations as it saved), and queued
  // only once it has committed, as Edit and Revoke are.
  test("audits the grant an approval saves from its transaction's reads, after the commit", async () => {
    mocks.tx.membership.findMany.mockResolvedValue([{ userId: "user-1", organizationId: "org-1" }]);
    vi.mocked(prisma.$transaction).mockImplementationOnce((async (run: (tx: unknown) => unknown) => {
      const result = await run(mocks.tx);
      mocks.sequence.push("commit");
      return result;
    }) as never);
    vi.mocked(queueAuditEventBackground).mockImplementation(() => {
      mocks.sequence.push("audit");
      return Promise.resolve();
    });

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: expect.stringMatching(/^(created|updated)$/),
        targetType: "mcpGrant",
        targetId: "grant-1",
        userId: "user-1",
        organizationId: "org-1",
      })
    );
    expect(mocks.sequence.slice(mocks.sequence.indexOf("commit"))).toEqual(["commit", "audit"]);
  });

  test("audits the grant an approval with no MCP scope ends, filed where it reached", async () => {
    mocks.consents = [ownRow("consent-1", ["openid", "offline_access"], thisSecond())];
    mocks.grantRows = [ORG_GRANT];
    mocks.tx.mcpGrant.findMany.mockResolvedValue([ORG_GRANT]);

    await revokeTokensBeyondConsentAfterHandler(
      ctx("/oauth2/consent", { accept: true, oauth_query: oauthQuery, scope: "openid offline_access" })
    );

    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "deleted",
        targetType: "mcpGrant",
        targetId: "grant-1",
        organizationId: "org-1",
      })
    );
  });

  // Dependencies are hints (spec story 16): a grant giving Charts without Feedback records is saved as
  // chosen, and the chart tools answer "not permitted" naming what they need.
  test("saves a grant that leaves a permission's dependency out, as chosen", async () => {
    mocks.consents = [
      ownRow("consent-1", ["dashboards:read", "feedbackRecords:read"], new Date("2026-10-08T10:00:00Z")),
    ];

    await revokeTokensBeyondConsentAfterHandler(
      ctx(
        "/oauth2/consent",
        {
          accept: true,
          oauth_query: oauthQuery,
          scope: "dashboards:read feedbackRecords:read",
          mcp_grant: { permissions: { charts: "read" } },
        },
        { redirect: true, url: "https://client/cb" }
      )
    );

    expect(mocks.tx.mcpGrant.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ permissions: { charts: "read" } }),
      })
    );
  });

  test("folds duplicate consent rows into the newest, so /authorize can't read a stale wider one", async () => {
    mocks.consents = [
      consentRow("consent-old", ["surveys:read", "responses:read", "offline_access"], new Date(1_000)),
      consentRow("consent-new", NARROW, new Date(2_000)),
    ];

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1", id: { not: "consent-new" } },
    });
    expect(mocks.tx.oauthConsent.update).not.toHaveBeenCalled();
  });

  // Two tabs approve the same client: the later write owns the decision, and its own hook saves its grant.
  test("saves no grant for an approval whose consent another tab's approval has since rewritten", async () => {
    // Same scopes, same row: only the write the adapter recorded tells this request's approval apart.
    mocks.consents = [consentRow("consent-1", NARROW, thisSecond())];
    mocks.ownWrites.add(`consent-1@${thisSecond().getTime() - 1000}`);

    await revokeTokensBeyondConsentAfterHandler(
      ctx("/oauth2/consent", {
        accept: true,
        oauth_query: oauthQuery,
        mcp_grant: { permissions: { surveys: "read" } },
      })
    );

    expect(mocks.tx.mcpGrant.upsert).not.toHaveBeenCalled();
    expect(endedTokensBeyondConsent()).toBe(true);
  });

  test("leaves duplicate consents unfolded when it refuses the approval", async () => {
    mocks.consents = [
      ownRow("consent-1", NARROW, thisSecond()),
      consentRow("consent-old", ["surveys:read", "responses:read", "offline_access"], new Date(2_000)),
    ];

    await revokeTokensBeyondConsentAfterHandler(
      ctx("/oauth2/consent", {
        accept: true,
        oauth_query: oauthQuery,
        mcp_grant: { permissions: { workflows: "read" } },
      })
    ).catch(() => undefined);

    expect(mocks.tx.oauthConsent.deleteMany).not.toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id: { not: "consent-1" } }) })
    );
  });

  test("on a same-second tie, keeps the row the approval just wrote", async () => {
    const sameSecond = thisSecond();
    // The approval asked for NARROW (the signed query's scope), so the NARROW row is the one it wrote.
    mocks.consents = [
      consentRow("consent-a", ["surveys:read", "responses:read", "offline_access"], sameSecond),
      ownRow("consent-b", NARROW, sameSecond),
    ];

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1", id: { not: "consent-b" } },
    });
    expect(mocks.tx.oauthConsent.update).not.toHaveBeenCalled();
  });

  test("on a same-second tie, a widening re-approval keeps what the user approved", async () => {
    const WIDE = ["surveys:read", "responses:read", "offline_access"];
    mocks.getOAuthProviderState.mockResolvedValue({
      query: new URLSearchParams({ client_id: "client-1", scope: WIDE.join(" ") }).toString(),
    });
    const sameSecond = thisSecond();
    mocks.consents = [consentRow("consent-a", NARROW, sameSecond), ownRow("consent-b", WIDE, sameSecond)];

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1", id: { not: "consent-b" } },
    });
    expect(mocks.tx.oauthConsent.update).not.toHaveBeenCalled();
  });

  test("on a same-second tie, the scopes accepted in the body name the row the approval wrote", async () => {
    const sameSecond = thisSecond();
    // The query asked for every scope; the user accepted NARROW only, so NARROW is what was stored.
    mocks.getOAuthProviderState.mockResolvedValue({
      query: new URLSearchParams({
        client_id: "client-1",
        scope: "surveys:read responses:read offline_access",
      }).toString(),
    });
    mocks.consents = [
      consentRow("consent-a", ["surveys:read", "responses:read", "offline_access"], sameSecond),
      ownRow("consent-b", NARROW, sameSecond),
    ];

    await revokeTokensBeyondConsentAfterHandler(
      ctx("/oauth2/consent", { accept: true, scope: NARROW.join(" ") }, { redirect: true })
    );

    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1", id: { not: "consent-b" } },
    });
  });

  test("on a same-second tie after a refused request, names no write and keeps what every row allows", async () => {
    const sameSecond = thisSecond();
    mocks.consents = [
      consentRow("consent-a", NARROW, sameSecond),
      consentRow("consent-b", ["surveys:read", "responses:read", "offline_access"], sameSecond),
    ];

    await revokeTokensBeyondConsentAfterHandler(
      ctx(
        "/oauth2/update-consent",
        { id: "consent-b", update: { scopes: ["nope"] } },
        new APIError("BAD_REQUEST")
      )
    );

    // The refused request wrote nothing, so the wide row it named isn't trusted as the latest write.
    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1", id: { not: "consent-a" } },
    });
  });

  test("ignores a malformed scope in the body rather than failing", async () => {
    await revokeTokensBeyondConsentAfterHandler(ctx("/oauth2/consent", { accept: true, scope: 1 }));

    expect(logger.error).not.toHaveBeenCalled();
    expect(endedTokensBeyondConsent()).toBe(true);
  });

  test("on a same-second tie from an earlier write, trusts no row and keeps what every tied row allows", async () => {
    // The approval's scopes match consent-a, but both rows were stamped long before this request, as
    // when an accepted path (a prompt=login bounce) writes nothing.
    const earlier = new Date(Date.now() - 60_000);
    mocks.consents = [
      consentRow("consent-a", ["surveys:read", "responses:read", "offline_access"], earlier),
      consentRow("consent-b", NARROW, earlier),
    ];
    mocks.getOAuthProviderState.mockResolvedValue({
      query: new URLSearchParams({
        client_id: "client-1",
        scope: "surveys:read responses:read offline_access",
      }).toString(),
    });

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(mocks.tx.oauthConsent.update).toHaveBeenCalledWith({
      where: { id: "consent-a" },
      data: { scopes: NARROW },
    });
  });

  test("on a same-second tie no write can be named, so keeps what every tied row allows", async () => {
    mocks.getOAuthProviderState.mockResolvedValue({
      query: new URLSearchParams({ client_id: "client-1", scope: "openid" }).toString(),
    });
    const sameSecond = thisSecond();
    mocks.consents = [
      consentRow("consent-a", ["surveys:read", "responses:read", "offline_access"], sameSecond),
      consentRow("consent-b", NARROW, sameSecond),
    ];

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(mocks.tx.oauthConsent.update).toHaveBeenCalledWith({
      where: { id: "consent-a" },
      data: { scopes: NARROW },
    });
  });

  test("on a same-second tie, update-consent keeps the row it updated", async () => {
    const sameSecond = thisSecond();
    mocks.consents = [
      consentRow("consent-a", NARROW, sameSecond),
      ownRow("consent-b", ["surveys:read", "responses:read", "offline_access"], sameSecond),
    ];

    await revokeTokensBeyondConsentAfterHandler(
      ctx("/oauth2/update-consent", { id: "consent-b", update: { scopes: [] } }, { id: "consent-b" })
    );

    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
      where: { userId: "user-1", clientId: "client-1", id: { not: "consent-b" } },
    });
  });

  test("warns when an accepted approval can't be mapped to its client", async () => {
    mocks.getOAuthProviderState.mockResolvedValue(null);

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(logger.warn).toHaveBeenCalledWith({ userId: "user-1" }, expect.any(String));
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("reconciles an update-consent through the consent it names", async () => {
    await revokeTokensBeyondConsentAfterHandler(
      ctx("/oauth2/update-consent", { id: "consent-1", update: { scopes: NARROW } }, { id: "consent-1" })
    );

    expect(endedTokensBeyondConsent()).toBe(true);
  });

  test("still reconciles when the provider's answer is an error, since the consent may be written", async () => {
    await revokeTokensBeyondConsentAfterHandler(approve(new APIError("BAD_REQUEST")));

    expect(endedTokensBeyondConsent()).toBe(true);
  });

  test("leaves a skipConsent client alone: the provider issues its tokens without consulting consent", async () => {
    mocks.consents = [consentRow("consent-1", NARROW, new Date(2_000), true)];

    await revokeTokensBeyondConsentAfterHandler(approve());
    expect(endedTokensBeyondConsent()).toBe(false);
  });

  test("retries a failure once, logging the first one, so a transient error doesn't leave tokens behind", async () => {
    mocks.tx.$executeRaw.mockResolvedValue(1).mockRejectedValueOnce(new Error("deadlock detected"));

    await revokeTokensBeyondConsentAfterHandler(approve());

    expect(logger.error).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.objectContaining({ errName: "Error" }), userId: "user-1" }),
      expect.any(String)
    );
    expect(logger.info).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", clientId: "client-1" }),
      expect.any(String)
    );
  });

  test("fails an approval whose grant can't be saved, without logging the error's message", async () => {
    mocks.tx.$executeRaw.mockRejectedValue(new Error("connection reset for answer 'secret'"));

    const thrown = await revokeTokensBeyondConsentAfterHandler(approve()).catch((error: unknown) => error);

    expect(thrown).toBeInstanceOf(APIError);
    expect((thrown as APIError).statusCode).toBe(500);
    expect((thrown as APIError).body).toMatchObject({ code: MCP_GRANT_NOT_SAVED_CODE });
    expect(logger.error).toHaveBeenCalledWith(
      { err: expect.objectContaining({ errName: "Error" }), userId: "user-1" },
      expect.any(String)
    );
    expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain("secret");
  });

  test("logs a failed update-consent instead of failing it: it saves no grant", async () => {
    mocks.tx.$executeRaw.mockRejectedValue(new Error("connection reset"));

    await expect(
      revokeTokensBeyondConsentAfterHandler(
        ctx("/oauth2/update-consent", { id: "consent-1", update: { scopes: NARROW } }, { id: "consent-1" })
      )
    ).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ err: expect.objectContaining({ errName: "Error" }), userId: "user-1" }),
      expect.stringContaining("refresh check still applies")
    );
  });

  test("leaves a client without a consent row alone: skipConsent clients and revokes aren't its job", async () => {
    mocks.consents = [];

    await revokeTokensBeyondConsentAfterHandler(approve());
    expect(endedTokensBeyondConsent()).toBe(false);
  });

  describe("an approval that chooses organization & workspace access", () => {
    const WORKSPACE_GRANT = {
      ...ORG_GRANT,
      access: "workspaces",
      organizations: [],
      workspaces: [{ workspaceId: "ws-1" }, { workspaceId: "ws-2" }],
    };
    const approveAccess = (access: Record<string, unknown>) =>
      ctx(
        "/oauth2/consent",
        { accept: true, mcp_grant: { permissions: { surveys: "read" }, ...access } },
        { redirect: true, url: "https://client/cb" }
      );

    beforeEach(() => {
      mocks.grantRows = [WORKSPACE_GRANT];
      vi.mocked(resolveMcpGrantSelection).mockReset();
      mocks.tx.mcpGrant.upsert.mockResolvedValue({ ...WORKSPACE_GRANT, permissions: { surveys: "read" } });
    });

    test("locks the user's row, then the grant and the consents, and narrows SpiceDB only once nothing can refuse, then saves", async () => {
      vi.mocked(resolveMcpGrantSelection).mockResolvedValue({
        status: "ok",
        access: { access: "workspaces", workspaceIds: ["ws-1"] },
      });

      await revokeTokensBeyondConsentAfterHandler(
        approveAccess({ access: "workspaces", workspaceIds: ["ws-1"] })
      );

      // The user's row first, the order a member removal takes it in before this user's grant and consents.
      expect(mocks.sequence).toEqual(["share user", "lock grant", "lock consents", "delete relationships"]);
      expect(deleteMcpGrantRelationshipsBeforeCommit).toHaveBeenCalledWith(
        expect.objectContaining({ id: "grant-1", workspaceIds: ["ws-1", "ws-2"] }),
        { access: "workspaces", workspaceIds: ["ws-1"] }
      );
      expect(mocks.tx.mcpGrantWorkspace.deleteMany).toHaveBeenCalledWith({
        where: { grantId: "grant-1", workspaceId: { notIn: ["ws-1"] } },
      });
      // What the save adds is projected after the commit.
      expect(reconcileMcpGrantRelationships).toHaveBeenCalledWith({ grantIds: ["grant-1"] });
      // The reconciler can hold the grant row for 30 s; the save allows for that, then 15 s of its own.
      expect(prisma.$transaction).toHaveBeenCalledWith(expect.any(Function), { timeout: 45_000 });
    });

    // A refusal after the SpiceDB delete would commit unchanged rows over relationships that no longer
    // match them, and nothing would repair it: the cap check runs first.
    test("refuses a grant the scopes leave nothing of without narrowing SpiceDB", async () => {
      vi.mocked(resolveMcpGrantSelection).mockResolvedValue({
        status: "ok",
        access: { access: "workspaces", workspaceIds: ["ws-1"] },
      });

      const thrown = await revokeTokensBeyondConsentAfterHandler(
        ctx(
          "/oauth2/consent",
          {
            accept: true,
            mcp_grant: { permissions: { workflows: "read" }, access: "workspaces", workspaceIds: ["ws-1"] },
          },
          { redirect: true, url: "https://client/cb" }
        )
      ).catch((error: unknown) => error);

      expect((thrown as APIError).statusCode).toBe(400);
      expect(deleteMcpGrantRelationshipsBeforeCommit).not.toHaveBeenCalled();
      expect(mocks.tx.mcpGrant.upsert).not.toHaveBeenCalled();
    });

    test("refuses a selection the user can't make with a 422, and saves nothing", async () => {
      vi.mocked(resolveMcpGrantSelection).mockResolvedValue({ status: "unavailable", field: "workspaceIds" });

      const thrown = await revokeTokensBeyondConsentAfterHandler(
        approveAccess({ access: "workspaces", workspaceIds: ["ws-foreign"] })
      ).catch((error: unknown) => error);

      expect((thrown as APIError).statusCode).toBe(422);
      expect((thrown as APIError).body).toMatchObject({
        error: "invalid_request",
        error_description: "Pick only workspaces you have access to.",
        code: MCP_GRANT_SELECTION_UNAVAILABLE_CODE,
      });
      expect(mocks.tx.mcpGrant.upsert).not.toHaveBeenCalled();
      expect(deleteMcpGrantRelationshipsBeforeCommit).not.toHaveBeenCalled();
      expect(mocks.sequence).not.toContain("lock consents");
    });

    test("names organizations when the refused selection is of organizations", async () => {
      vi.mocked(resolveMcpGrantSelection).mockResolvedValue({
        status: "unavailable",
        field: "organizationIds",
      });

      const thrown = await revokeTokensBeyondConsentAfterHandler(
        approveAccess({ access: "organizations", organizationIds: ["org-foreign"] })
      ).catch((error: unknown) => error);

      expect((thrown as APIError).body).toMatchObject({
        error_description: "Pick only organizations you have access to.",
      });
    });

    test("fails the approval, changing nothing, when SpiceDB can't apply the narrowing, and repairs the grant", async () => {
      vi.mocked(resolveMcpGrantSelection).mockResolvedValue({ status: "ok", access: { access: "all" } });
      vi.mocked(deleteMcpGrantRelationshipsBeforeCommit).mockRejectedValue(new Error("spicedb down"));
      vi.mocked(prisma.mcpGrant.findUnique).mockResolvedValue(WORKSPACE_GRANT as never);

      const thrown = await revokeTokensBeyondConsentAfterHandler(approveAccess({ access: "all" })).catch(
        (error: unknown) => error
      );

      expect((thrown as APIError).statusCode).toBe(500);
      expect((thrown as APIError).body).toMatchObject({ code: MCP_GRANT_NOT_SAVED_CODE });
      // Tried twice, each time the last step before the grant write, which never ran; each attempt's
      // transaction rolls back what it locked and folded.
      expect(deleteMcpGrantRelationshipsBeforeCommit).toHaveBeenCalledTimes(2);
      expect(mocks.tx.mcpGrant.upsert).not.toHaveBeenCalled();
      // The grant is reconciled from its committed rows after each failed attempt.
      expect(reconcileMcpGrantRelationships).toHaveBeenCalledWith({ grantIds: ["grant-1"] });
    });

    test("doesn't touch a skipConsent client's grant from a crafted approval", async () => {
      mocks.tx.oauthClient.findUnique.mockResolvedValue({ skipConsent: true });

      await revokeTokensBeyondConsentAfterHandler(approveAccess({ access: "all" }));

      expect(mocks.sequence).toEqual([]);
      expect(resolveMcpGrantSelection).not.toHaveBeenCalled();
      expect(mocks.tx.mcpGrant.upsert).not.toHaveBeenCalled();
    });

    describe("a failed approval leaves the consent as it was", () => {
      const WIDE_SCOPES = ["surveys:read", "responses:read", "offline_access"];
      const RESOURCE = "https://formbricks.test/api/mcp";
      const approvalBody = (access: Record<string, unknown>) => ({
        accept: true,
        oauth_query: oauthQuery,
        mcp_grant: { permissions: { surveys: "read" }, ...access },
      });
      /** The before-hook's read, then the provider's write (`mocks.consents`), then the after-hook. */
      const approveWith = async (
        previous: Record<string, unknown>[],
        access: Record<string, unknown>
      ): Promise<unknown> => {
        vi.mocked(prisma.oauthConsent.findMany).mockResolvedValue(previous as never);
        await snapshotConsentBeforeApprovalHandler(ctx("/oauth2/consent", approvalBody(access)));
        return revokeTokensBeyondConsentAfterHandler(
          ctx("/oauth2/consent", approvalBody(access), { redirect: true, url: "https://client/cb" })
        ).catch((error: unknown) => error);
      };
      const PREVIOUS = {
        id: "consent-1",
        scopes: WIDE_SCOPES,
        resources: [RESOURCE],
        requestedUserInfoClaims: [],
        updatedAt: new Date("2026-10-01T00:00:00Z"),
      };

      beforeEach(() => {
        // What the provider wrote before the after-hook ran: this approval's narrower scopes.
        mocks.consents = [ownRow("consent-1", NARROW, thisSecond())];
      });

      test("snapshots the session user's consent rows for the signed query's client", async () => {
        vi.mocked(prisma.oauthConsent.findMany).mockResolvedValue([] as never);

        await snapshotConsentBeforeApprovalHandler(ctx("/oauth2/consent", approvalBody({ access: "all" })));

        expect(mocks.verifyOAuthQueryParams).toHaveBeenCalledWith(oauthQuery, undefined);
        expect(prisma.oauthConsent.findMany).toHaveBeenCalledWith({
          where: { userId: "user-1", clientId: "client-1" },
          select: { id: true, scopes: true, resources: true, requestedUserInfoClaims: true, updatedAt: true },
        });
      });

      test.each([
        ["another path", () => ctx("/oauth2/update-consent", approvalBody({ access: "all" }))],
        ["a Deny", () => ctx("/oauth2/consent", { ...approvalBody({ access: "all" }), accept: false })],
        ["a query without its signature", () => ctx("/oauth2/consent", { accept: true })],
        [
          "a query whose signature doesn't verify",
          () => {
            mocks.verifyOAuthQueryParams.mockResolvedValue(false);
            return ctx("/oauth2/consent", approvalBody({ access: "all" }));
          },
        ],
        [
          "no session",
          () => {
            mocks.getSessionFromCtx.mockResolvedValue(null);
            return ctx("/oauth2/consent", approvalBody({ access: "all" }));
          },
        ],
      ])("snapshots nothing for %s", async (_case, hookCtx) => {
        await snapshotConsentBeforeApprovalHandler(hookCtx());

        expect(prisma.oauthConsent.findMany).not.toHaveBeenCalled();
      });

      test("a 422 deletes the consent a new client's approval created, under the grant's lock, in its transaction", async () => {
        mocks.grantRows = [];
        vi.mocked(resolveMcpGrantSelection).mockResolvedValue({
          status: "unavailable",
          field: "workspaceIds",
        });

        const thrown = await approveWith([], { access: "workspaces", workspaceIds: ["ws-foreign"] });

        expect((thrown as APIError).statusCode).toBe(422);
        expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
          where: { userId: "user-1", clientId: "client-1", id: { in: ["consent-1"] } },
        });
        expect(mocks.tx.oauthConsent.update).not.toHaveBeenCalled();
        expect(mocks.sequence).toEqual(["share user", "lock grant", "lock consents"]);
        expect(prisma.$transaction).toHaveBeenCalledTimes(1);
        expect(mocks.tx.mcpGrant.upsert).not.toHaveBeenCalled();
      });

      test("a 422 puts a re-approval's narrowed consent back to the scopes it had", async () => {
        vi.mocked(resolveMcpGrantSelection).mockResolvedValue({
          status: "unavailable",
          field: "workspaceIds",
        });

        const thrown = await approveWith([PREVIOUS], { access: "workspaces", workspaceIds: ["ws-foreign"] });

        expect((thrown as APIError).statusCode).toBe(422);
        expect(mocks.tx.oauthConsent.update).toHaveBeenCalledWith({
          where: { id: "consent-1" },
          data: {
            scopes: WIDE_SCOPES,
            resources: [RESOURCE],
            requestedUserInfoClaims: [],
            updatedAt: PREVIOUS.updatedAt,
          },
        });
        expect(mocks.tx.oauthConsent.deleteMany).not.toHaveBeenCalled();
        // Nothing beyond the consent ended: the consent the tokens were issued under is back.
        expect(endedTokensBeyondConsent()).toBe(false);
      });

      test("a 500 deletes the consent a new client's approval created, in a transaction of its own", async () => {
        mocks.grantRows = [];
        vi.mocked(resolveMcpGrantSelection).mockResolvedValue({ status: "ok", access: { access: "all" } });
        mocks.tx.mcpGrant.upsert.mockRejectedValue(new Error("connection reset"));

        const thrown = await approveWith([], { access: "all" });

        expect((thrown as APIError).statusCode).toBe(500);
        expect((thrown as APIError).body).toMatchObject({ code: MCP_GRANT_NOT_SAVED_CODE });
        // Two attempts, then the compensation, which takes the grant's lock before the consent rows.
        expect(prisma.$transaction).toHaveBeenCalledTimes(3);
        expect(mocks.sequence.slice(-2)).toEqual(["share grant", "lock consents"]);
        expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenLastCalledWith({
          where: { userId: "user-1", clientId: "client-1", id: { in: ["consent-1"] } },
        });
      });

      test("a 500 puts a narrowing re-approval's consent back when SpiceDB can't apply the narrowing", async () => {
        vi.mocked(resolveMcpGrantSelection).mockResolvedValue({
          status: "ok",
          access: { access: "workspaces", workspaceIds: ["ws-1"] },
        });
        vi.mocked(deleteMcpGrantRelationshipsBeforeCommit).mockRejectedValue(new Error("spicedb down"));

        const thrown = await approveWith([PREVIOUS], { access: "workspaces", workspaceIds: ["ws-1"] });

        expect((thrown as APIError).statusCode).toBe(500);
        expect(mocks.tx.oauthConsent.update).toHaveBeenCalledWith({
          where: { id: "consent-1" },
          data: expect.objectContaining({ scopes: WIDE_SCOPES, updatedAt: PREVIOUS.updatedAt }),
        });
        expect(mocks.tx.mcpGrant.upsert).not.toHaveBeenCalled();
      });

      // Another tab saved between this request's snapshot and its write: what the write replaced is put
      // back, not what the snapshot read.
      test("puts back what the provider's write replaced, over what the snapshot read", async () => {
        vi.mocked(resolveMcpGrantSelection).mockResolvedValue({
          status: "unavailable",
          field: "workspaceIds",
        });
        const replacedByWrite = { ...PREVIOUS, scopes: NARROW, updatedAt: new Date("2026-10-02T00:00:00Z") };
        vi.mocked(readConsentPreimages).mockResolvedValueOnce({
          replaced: [replacedByWrite],
          createdIds: new Set(),
        });

        await approveWith([PREVIOUS], { access: "workspaces", workspaceIds: ["ws-foreign"] });

        expect(mocks.tx.oauthConsent.update).toHaveBeenCalledWith({
          where: { id: "consent-1" },
          data: {
            scopes: NARROW,
            resources: [RESOURCE],
            requestedUserInfoClaims: [],
            updatedAt: replacedByWrite.updatedAt,
          },
        });
      });

      test("deletes a row the provider's write created, though the snapshot read it", async () => {
        vi.mocked(resolveMcpGrantSelection).mockResolvedValue({
          status: "unavailable",
          field: "workspaceIds",
        });
        vi.mocked(readConsentPreimages).mockResolvedValueOnce({
          replaced: [],
          createdIds: new Set(["consent-1"]),
        });

        await approveWith([PREVIOUS], { access: "workspaces", workspaceIds: ["ws-foreign"] });

        expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
          where: { userId: "user-1", clientId: "client-1", id: { in: ["consent-1"] } },
        });
        expect(mocks.tx.oauthConsent.update).not.toHaveBeenCalled();
      });

      test("restores the rows the snapshot holds, deletes those it doesn't, and recreates none", async () => {
        vi.mocked(resolveMcpGrantSelection).mockResolvedValue({
          status: "unavailable",
          field: "workspaceIds",
        });
        mocks.consents = [
          ownRow("consent-1", NARROW, thisSecond()),
          ownRow("consent-gone", NARROW, thisSecond()),
        ];

        await approveWith([PREVIOUS, { ...PREVIOUS, id: "consent-deleted-since" }], { access: "all" });

        // A row deleted since the snapshot isn't recreated; one created since is deleted.
        expect(mocks.tx.oauthConsent.update).toHaveBeenCalledTimes(1);
        expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({
          where: { userId: "user-1", clientId: "client-1", id: { in: ["consent-gone"] } },
        });
      });

      test("warns, and still fails the approval, when no snapshot names the client", async () => {
        vi.mocked(resolveMcpGrantSelection).mockResolvedValue({ status: "ok", access: { access: "all" } });
        mocks.tx.mcpGrant.upsert.mockRejectedValue(new Error("connection reset"));

        const thrown = await revokeTokensBeyondConsentAfterHandler(approveAccess({ access: "all" })).catch(
          (error: unknown) => error
        );

        expect((thrown as APIError).statusCode).toBe(500);
        expect(logger.warn).toHaveBeenCalledWith(
          expect.objectContaining({ userId: "user-1" }),
          "OAuth approval failed but no snapshot of its consent was read; the consent stays as written"
        );
        expect(mocks.tx.oauthConsent.update).not.toHaveBeenCalled();
      });

      test("logs, and still fails the approval, when restoring the consent fails", async () => {
        vi.mocked(resolveMcpGrantSelection).mockResolvedValue({ status: "ok", access: { access: "all" } });
        mocks.tx.mcpGrant.upsert.mockRejectedValue(new Error("connection reset"));
        mocks.tx.oauthConsent.update.mockRejectedValue(new Error("connection reset"));

        const thrown = await approveWith([PREVIOUS], { access: "all" });

        expect((thrown as APIError).statusCode).toBe(500);
        expect(logger.error).toHaveBeenCalledWith(
          expect.objectContaining({ userId: "user-1", clientId: "client-1" }),
          "OAuth approval failed and restoring its consent failed too"
        );
      });
    });

    test("keeps going when reconciling the grant after a failure fails too", async () => {
      vi.mocked(resolveMcpGrantSelection).mockResolvedValue({ status: "ok", access: { access: "all" } });
      vi.mocked(deleteMcpGrantRelationshipsBeforeCommit).mockRejectedValue(new Error("spicedb down"));
      vi.mocked(prisma.mcpGrant.findUnique).mockRejectedValue(new Error("db down"));

      const thrown = await revokeTokensBeyondConsentAfterHandler(approveAccess({ access: "all" })).catch(
        (error: unknown) => error
      );

      expect((thrown as APIError).statusCode).toBe(500);
      expect(logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "user-1" }),
        "Reconciling an MCP grant after a failed approval failed"
      );
    });
  });
});

describe("revokeOAuthGrantsAfterPasswordReset (ENG-7364)", () => {
  test("ends the user's grants, consents and tokens, then settles the deleted grants as the system", async () => {
    mocks.grantRows = [ORG_GRANT];
    mocks.tx.mcpGrant.findMany.mockResolvedValue([ORG_GRANT]);

    await revokeOAuthGrantsAfterPasswordReset("user-1");

    expect(markOAuthRevocation).toHaveBeenCalledWith({ userId: "user-1" });
    expect(mocks.tx.oauthConsent.deleteMany).toHaveBeenCalledWith({ where: { userId: "user-1" } });
    expect(mocks.tx.oauthRefreshToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "user-1", revoked: null } })
    );
    expect(mocks.tx.oauthAccessToken.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { userId: "user-1", revoked: null } })
    );
    // After the commit: the deleted grant loses its relationships and is audited by the system.
    expect(removeDeletedMcpGrantRelationships).toHaveBeenCalledWith([
      expect.objectContaining({ id: "grant-1" }),
    ]);
    expect(queueAuditEventBackground).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "system", organizationId: "org-1", action: "deleted" })
    );
  });

  test("logs a failure instead of failing the completed reset", async () => {
    const boom = new Error("db down");
    mocks.tx.oauthRefreshToken.updateMany.mockRejectedValueOnce(boom);

    await expect(revokeOAuthGrantsAfterPasswordReset("user-1")).resolves.toBeUndefined();

    expect(logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", err: expect.anything() }),
      "Failed to revoke OAuth grants after password reset"
    );
  });
});
