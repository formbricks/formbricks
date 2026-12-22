import { APIError } from "better-auth/api";
import { beforeEach, expect, vi } from "vitest";
import { deleteMcpGrantRelationshipsBeforeCommit } from "@/lib/authzed/mcp-grant";
import { resolveMcpGrantSelection } from "@/modules/mcp/access-options";
import { revokeOAuthConsentBeforeHandler } from "../mcp-grant-revocation";

/**
 * Mock Prisma to check hook decisions, consent writes and audit events.
 * `oauth-grant-revocation.integration.test.ts` checks which tokens the SQL revokes
 * against a real database and provider during a concurrent refresh.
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
vi.mock("@better-auth/core/context", async () => {
  const { mockRequestState } = await import("../__mocks__/request-state");
  return mockRequestState(mocks.requestState);
});
// Match the adapter's writes by the exact id and timestamp recorded by `ownRow`.
vi.mock("../oauth-consent-writes", () => ({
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
vi.mock("../mcp-oauth-provider-options", () => ({
  MCP_OAUTH_CODE_EXPIRES_IN_SECONDS: 600,
  MCP_OAUTH_REFRESH_TOKEN_PREFIX: "fbor_",
}));
vi.mock("../oauth-revocation-marker", async (importOriginal) => ({
  // The skew rule is the real one; the mark itself is a test's to set.
  isIssuedBeforeRevocation: (await importOriginal<typeof import("../oauth-revocation-marker")>())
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
export const ORG_GRANT = {
  id: "grant-1",
  userId: "user-1",
  clientId: "client-1",
  access: "organizations",
  permissions: {},
  organizations: [{ organizationId: "org-1" }],
  workspaces: [],
};

type TCtx = Parameters<typeof revokeOAuthConsentBeforeHandler>[0];
export const ctx = (path: string, body: unknown, returned?: unknown): TCtx =>
  ({ path, body, context: { returned } }) as unknown as TCtx;

export const expectApiError = async (promise: Promise<unknown>, status: string, error?: string) => {
  const thrown = await promise.then(
    () => null,
    (e: unknown) => e
  );
  expect(thrown).toBeInstanceOf(APIError);
  expect((thrown as APIError).status).toBe(status);
  if (error) expect((thrown as APIError).body).toMatchObject({ error });
};

const recordWrite = (operation: string, count: number) => () => {
  mocks.calls.push(operation);
  return Promise.resolve({ count });
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.calls.length = 0;
  mocks.sequence.length = 0;
  mocks.requestState.clear();
  mocks.verifyOAuthQueryParams.mockResolvedValue(true);
  mocks.tx.oauthConsent.deleteMany.mockImplementation(recordWrite("delete consent", 1));
  mocks.tx.oauthRefreshToken.updateMany.mockImplementation(recordWrite("revoke refresh tokens", 2));
  mocks.tx.oauthAccessToken.updateMany.mockImplementation(recordWrite("revoke access tokens", 0));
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
  mocks.tx.mcpGrant.deleteMany.mockImplementation(recordWrite("delete grant", 1));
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
export const thisSecond = (): Date => new Date(Math.floor(Date.now() / 1000) * 1000);

/** A consent row as the locking read returns it. */
export const consentRow = (
  id: string,
  scopes: string[],
  updatedAt: Date,
  skipConsent = false
): TMockConsent => ({
  id,
  clientId: "client-1",
  scopes,
  updatedAt,
  skipConsent,
});
/** A consent row this request wrote: the adapter recorded its write. */
export const ownRow = (...args: Parameters<typeof consentRow>): TMockConsent => {
  const row = consentRow(...args);
  mocks.ownWrites.add(`${row.id}@${row.updatedAt.getTime()}`);
  return row;
};

/** Whether the hook went on to end tokens beyond the consent (the raw writes; which rows is SQL's job). */
export const endedTokensBeyondConsent = (): boolean => mocks.tx.$executeRaw.mock.calls.length > 0;
export const WIDE = ["surveys:read", "responses:read", "offline_access"];
export const refreshCtx = (
  refreshToken: unknown = "fbor_raw-token",
  returned: unknown = { access_token: "a" }
) => ctx("/oauth2/token", { grant_type: "refresh_token", refresh_token: refreshToken }, returned);
export const storedRow = (skipConsent = false) => ({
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
export const consentWith = (...scopes: string[][]) => {
  mocks.consents = scopes.map((consentScopes, i) =>
    consentRow(`consent-${i}`, consentScopes, new Date(Date.UTC(2026, 9, 8, 10, 0, 59 - i)))
  );
};
export const NARROW = ["surveys:read", "offline_access"];
export const oauthQuery = new URLSearchParams({
  client_id: "client-1",
  scope: NARROW.join(" "),
  sig: "s",
}).toString();
export const approve = (returned: unknown = { redirect: true, url: "https://client/cb" }) =>
  ctx("/oauth2/consent", { accept: true, oauth_query: oauthQuery }, returned);
export const WORKSPACE_GRANT = {
  ...ORG_GRANT,
  access: "workspaces",
  organizations: [],
  workspaces: [{ workspaceId: "ws-1" }, { workspaceId: "ws-2" }],
};
export const approveAccess = (access: Record<string, unknown>) =>
  ctx(
    "/oauth2/consent",
    { accept: true, mcp_grant: { permissions: { surveys: "read" }, ...access } },
    { redirect: true, url: "https://client/cb" }
  );

export const resetOauthGrantRevocationMocks = () => {
  mocks.getSessionFromCtx.mockResolvedValue({ user: { id: "user-1" } });
  mocks.getOAuthProviderState.mockResolvedValue({ query: oauthQuery });
  mocks.consents = [ownRow("consent-1", NARROW, new Date("2026-10-08T10:00:00Z"))];
};

export const resetOauthGrantRevocationApprovalFailuresMocks = () => {
  mocks.grantRows = [WORKSPACE_GRANT];
  vi.mocked(resolveMcpGrantSelection).mockReset();
  mocks.tx.mcpGrant.upsert.mockResolvedValue({ ...WORKSPACE_GRANT, permissions: { surveys: "read" } });
};

export { mocks };
