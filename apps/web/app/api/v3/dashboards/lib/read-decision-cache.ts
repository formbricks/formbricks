import "server-only";
import { type CacheKey, createCacheKey } from "@formbricks/cache";
import { logger } from "@formbricks/logger";
import { getV3RateLimitPrincipal } from "@/app/api/v3/lib/operation-rate-limit";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { getMcpGrantForActor } from "@/lib/authorization/context";
import { cache } from "@/lib/cache";

/**
 * The principal a read decision is kept for: the caller, and under View as the member read as too, so an
 * Owner's own decision never answers for a member they view as, nor the other way round.
 */
export const getDashboardReadPrincipal = ({
  authentication,
  viewAs,
}: {
  authentication: TV3Authentication;
  viewAs?: string;
}): string | null => {
  const principal = getV3RateLimitPrincipal(authentication);
  if (!principal) return null;
  return viewAs === undefined ? principal : `${principal}:as:${viewAs}`;
};

/**
 * How long a dashboard-bound read decision is reused. A dashboard opens with one request per widget and a
 * value list per filter, each asking the same questions of PostgreSQL and SpiceDB — the caller's role, the
 * workspace grant, the plan, each dataset; half a minute spares those while a lost grant still stops
 * reads soon after.
 *
 * The decisions kept (ADR-0060): `dashboard` (the workspace gate, and for a Dashboard Viewer
 * `dashboard.read`), `page:<pageId>` (a viewer's `dashboardPage.read`, one per page, so changing one page's
 * team limit never rides on another page's allow) and `dataset:<id>`. A team dashboard limit or a page
 * team limit does not move the dashboard's `updatedAt`, so a viewer who just lost a dashboard or a page
 * can keep reading what was already allowed for at most this TTL; a refusal is never kept, so a grant is
 * never delayed. Which records a viewer sees (Dashboard Viewer access) is never cached here: it is read
 * on every request.
 */
export const DASHBOARD_READ_DECISION_TTL_MS = 30_000;

type TDashboardDecisionScope = {
  dashboard: { id: string; updatedAt: Date };
  principal: string | null;
};

/** A null key skips both reads and writes when the decision cannot be shared. */
const getDashboardDecisionKey = (
  { dashboard, principal }: TDashboardDecisionScope,
  decision: string
): CacheKey | null => {
  // An MCP grant limited to selected organizations or workspaces (ADR-0042) decides less than its user
  // may: an allow the user's REST read, or a client with All access, kept here must never reach it, and a
  // narrowed client's decision must not be kept for the others either. Decided every time.
  if (!principal || getMcpGrantForActor({ type: "user", id: principal.split(":as:")[0] })) {
    return null;
  }

  // The principal is a user or API key id, and the decision names a dataset or page by id: nothing secret, and
  // short, so the key holds them as they are.
  return createCacheKey.custom(
    "analytics",
    dashboard.id,
    `read-decision:${principal}:${dashboard.updatedAt.getTime()}:${decision}`
  );
};

const cacheDashboardDecision = async (key: CacheKey, decision: object): Promise<void> => {
  const stored = await cache.set(key, decision, DASHBOARD_READ_DECISION_TTL_MS);
  if (!stored.ok) logger.warn({ error: stored.error }, "Could not cache a dashboard read decision");
};

/**
 * `decide`, answered for 30 seconds from the cache for the same principal, dashboard version and
 * `decision` (the dashboard itself, or one of its datasets). Only an allowed decision is kept: a refusal
 * is asked again every time, so a caller just granted access does not wait. A saved dashboard moves its
 * `updatedAt`, which starts over. Without a principal, under an MCP grant that selects organizations or
 * workspaces, or with the cache down, it decides every time.
 */
export const withCachedDashboardDecision = async <T extends object>(
  scope: TDashboardDecisionScope & { decision: string },
  decide: () => Promise<Response | T>
): Promise<Response | T> => {
  const key = getDashboardDecisionKey(scope, scope.decision);
  if (!key) return decide();

  const cached = await cache.get<T>(key);
  if (cached.ok && cached.data) return cached.data;

  const decided = await decide();
  if (cached.ok && !(decided instanceof Response)) {
    await cacheDashboardDecision(key, decided);
  }
  return decided;
};

/** Decide the misses together, but keep each allow under its own page key. */
export const withCachedPageDecisions = async (
  scope: TDashboardDecisionScope,
  pageIds: readonly string[],
  decide: (ids: string[]) => Promise<Set<string>>
): Promise<Set<string>> => {
  const pages = await Promise.all(
    pageIds.map(async (id) => {
      const key = getDashboardDecisionKey(scope, `page:${id}`);
      const cached = key ? await cache.get<{ allowed: true }>(key) : null;
      if (!cached?.ok) return { id, key: null, allowed: false };
      return { id, key, allowed: cached.data?.allowed === true };
    })
  );
  const misses = pages.filter(({ allowed }) => !allowed);
  if (misses.length === 0) return new Set(pageIds);

  const readable = await decide(misses.map(({ id }) => id));
  await Promise.all(
    misses.map(async ({ id, key }) => {
      if (key && readable.has(id)) {
        await cacheDashboardDecision(key, { allowed: true });
      }
    })
  );
  return new Set(pages.filter(({ id, allowed }) => allowed || readable.has(id)).map(({ id }) => id));
};
