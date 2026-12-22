/**
 * The PostgreSQL connection budget of the E2E job (.github/workflows/e2e.yml), and the pool cap that keeps
 * the Playwright workers inside it (ENG-8036, ENG-8037).
 *
 * Every process that imports `@formbricks/database` opens its own pg pool. Without `connection_limit` in
 * DATABASE_URL the pool grows to 2 × CPUs + 1 connections and keeps an idle connection for 5 minutes
 * (packages/database/src/prisma-adapter.ts). The job runs these processes against one Postgres service,
 * whose default `max_connections` is 100:
 *
 * - the app server (`pnpm start`, port 3000) and the Cloud server (`next start`, port 3001);
 * - the isolated webhook server (port 3002);
 * - the AuthZed CI outbox worker;
 * - one Playwright worker per CPU, each seeding fixtures through Prisma.
 *
 * With eight workers, the default 17 connections per pool already exceed that limit. The billing
 * project starts while Chromium is still active, so even idle pools from earlier requests can
 * block its first query. Cap the servers and outbox worker too, and expire idle clients between
 * bursts. This budgets 4 × 8 + 8 × 4 = 64 connections, leaving room for additional Next.js pools
 * and replacement workers.
 *
 * The cap holds for one worker per CPU up to 8 CPUs. A larger E2E_RUNNER or E2E_WORKERS, or another
 * process with a Prisma client in e2e.yml, needs this budget (and its test) revisited first.
 */

/** PostgreSQL's default `max_connections`; the E2E job's pgvector service runs with it. */
export const E2E_POSTGRES_MAX_CONNECTIONS = 100;

/** The pool size of one Playwright worker's Prisma client. */
export const PLAYWRIGHT_WORKER_CONNECTION_LIMIT = 4;

/**
 * How long, in seconds, a worker's query waits for one of its pooled connections. The default 5 s is sized
 * for a request; a burst like js-targeting.spec.ts's 39 seeded surveys queues behind 4 connections, and a test has
 * 120 s, so a slow runner waits instead of failing.
 */
export const PLAYWRIGHT_WORKER_POOL_TIMEOUT_SECONDS = 30;

/** Shown in `pg_stat_activity`, so a connection count can be split by process. */
export const PLAYWRIGHT_WORKER_APPLICATION_NAME = "formbricks-e2e-worker";

const SERVER_CONNECTION_LIMIT = 8;
const SERVER_PROCESSES = 4;

/** The CI job applies this to its disposable .env after migrations and before starting any app. */
export const withE2eServerPool = (databaseUrl: string): string => {
  const url = new URL(databaseUrl);
  url.searchParams.set("connection_limit", String(SERVER_CONNECTION_LIMIT));
  url.searchParams.set("max_idle_connection_lifetime", "5");
  return url.href;
};

/** Connection budget for one pool per server process and one per Playwright worker. */
export const e2eConnectionPeak = (workers: number): number =>
  SERVER_PROCESSES * SERVER_CONNECTION_LIMIT + workers * PLAYWRIGHT_WORKER_CONNECTION_LIMIT;

/**
 * DATABASE_URL for a Playwright process: `connection_limit` at most {@link PLAYWRIGHT_WORKER_CONNECTION_LIMIT}
 * (a smaller one is kept), and a `pool_timeout` and an `application_name` unless they are set. A missing or unparseable URL is
 * returned as it is, for `@formbricks/database` to report.
 */
export const withPlaywrightWorkerPool = (databaseUrl: string | undefined): string | undefined => {
  if (!databaseUrl || !URL.canParse(databaseUrl)) return databaseUrl;

  const url = new URL(databaseUrl);
  const currentLimit = Number.parseInt(url.searchParams.get("connection_limit") ?? "", 10);
  if (!(currentLimit > 0 && currentLimit <= PLAYWRIGHT_WORKER_CONNECTION_LIMIT)) {
    url.searchParams.set("connection_limit", String(PLAYWRIGHT_WORKER_CONNECTION_LIMIT));
  }
  if (!url.searchParams.has("pool_timeout")) {
    url.searchParams.set("pool_timeout", String(PLAYWRIGHT_WORKER_POOL_TIMEOUT_SECONDS));
  }
  if (!url.searchParams.has("application_name")) {
    url.searchParams.set("application_name", PLAYWRIGHT_WORKER_APPLICATION_NAME);
  }

  return url.toString();
};
