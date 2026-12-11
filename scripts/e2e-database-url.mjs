/**
 * The Prisma pool size for each Playwright worker (ENG-8036).
 *
 * Every Playwright worker imports `@formbricks/database` for its fixtures and seeds, so each opens a
 * pool of its own, and an idle connection stays open for five minutes. Without a `connection_limit`
 * that pool defaults to 2 × CPUs + 1, which on the 8 vCPU E2E runner is 17 per worker: 8 workers can
 * hold 136 connections next to the two app servers and the AuthZed outbox worker (17 each), well past
 * Postgres' default 100. Late in the run the Cloud server then failed to open a connection
 * ("too many clients already"), so `POST …/billing/checkout-sessions` answered 500 and billing.spec.ts
 * waited for a Stripe hand-off that never came.
 *
 * Four per worker leaves 8 × 4 + 3 × 17 = 83. A worker runs one test at a time, so four connections cover
 * a seed's parallel writes; a burst past that waits for a free connection rather than failing.
 */
export const E2E_WORKER_CONNECTION_LIMIT = 4;

/**
 * `databaseUrl` with the Playwright worker pool cap; a `connection_limit` the URL already sets wins.
 *
 * @param {string | undefined} databaseUrl
 * @returns {string | undefined}
 */
export const withE2eWorkerConnectionLimit = (databaseUrl) => {
  if (!databaseUrl) return databaseUrl;
  const url = new URL(databaseUrl);
  if (url.searchParams.has("connection_limit")) return databaseUrl;
  url.searchParams.set("connection_limit", String(E2E_WORKER_CONNECTION_LIMIT));
  return url.toString();
};
