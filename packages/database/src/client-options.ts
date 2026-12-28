import { DEFAULT_POOL_ACQUIRE_TIMEOUT_MS, MAX_TIMER_MS, createPrismaPgAdapter } from "./prisma-adapter";

/**
 * Columns a read without a `select` must not return — passed as `omit` to every Prisma client that
 * stands in for the app's: the real one in `client.ts` and the integration harness's Boolean-shaped
 * one (apps/web/integration/db-boolean.ts), both through `createAppPrismaClientOptions` below. One
 * constant, so the two cannot drift.
 *
 * `Response.ingestFlags` is Embedded Data ingest bookkeeping (ENG-1845) with one reader — the response
 * update in apps/web/lib/response/service.ts — which selects it explicitly, and an explicit `select`
 * still returns an omitted column. Every other read is a consumer: without this, the v2 management
 * responses routes and the pipeline payload served an internal column that no OpenAPI bundle describes
 * (ENG-2955). Omitted at the client rather than per query so the next internal column is one line here,
 * not a hunt through every route that forgot a `select`.
 *
 * `Response.notShown` (ENG-6936) is the next one: the results builders, the response card and v3
 * Responses select it; v1/v2 payloads, webhooks and integrations stay exactly as before.
 *
 * `Response.calBookings` (the details a Cal.com element reported) is omitted for the opposite reason: it is
 * a public field, but only the webhook body and `/api/v3/responses` carry it, so the v1 and v2 payloads
 * stay exactly what they were. Those two readers select it explicitly.
 *
 * `Response.inviteId` (the survey invite whose link created the response, ADR 0094) is kept out of every
 * response payload until the reads that publish it are built (ADR 0079): v1 and v2 reads return every
 * column of a response, so without this they would grow a field on the day the column exists.
 *
 * `Response.distributionId` and `Display.distributionId` (the distribution a response or display came
 * through, ADR 0113) stay out of v1 and v2 payloads for the same reason; v3 and the UI select them. So does
 * `Display.source` (a Social post's network), which only the distribution numbers read.
 *
 * `Response.continueKeyHash` and `Response.lastAnsweredAt` (Finish later, ADR 0120, 0124) never leave the
 * server at all: only `apps/web/modules/finish-later` reads them.
 */
export const PRISMA_GLOBAL_OMIT = {
  // Internal allocation history, selected explicitly by the survey editor and save paths.
  survey: { highestQuestionNumber: true },
  response: {
    ingestFlags: true,
    notShown: true,
    calBookings: true,
    inviteId: true,
    distributionId: true,
    continueKeyHash: true,
    lastAnsweredAt: true,
  },
  display: { distributionId: true, source: true },
} as const;

/**
 * Execution budget for the app client's `$transaction` calls, interactive and batch alike; a call that
 * passes its own `timeout` still wins. Prisma's own default is 5 s.
 *
 * Prisma's timeout cancels nothing on the server. When it fires, the ROLLBACK queues behind whatever
 * statement is still running, so the connection and its row locks stay held until that statement
 * finishes either way (ENG-3285). The budget therefore barely changes how long a slow transaction
 * occupies the pool — it decides whether the work it finished is kept or thrown away, and at 5 s it was
 * throwing away identify writes and response updates that were seconds from committing.
 */
export const APP_TRANSACTION_TIMEOUT_MS = 20_000;

/**
 * How much longer than pg-pool's own acquire timeout Prisma waits to *start* a transaction. Keeping
 * Prisma's `maxWait` the outer bound means a saturated pool fails with pg-pool's error, and a start is
 * never abandoned by Prisma while the pool is still about to hand it a connection.
 */
export const TRANSACTION_MAX_WAIT_HEADROOM_MS = 1_000;

export const getAppTransactionOptions = (
  poolAcquireTimeoutMillis: number
): { maxWait: number; timeout: number } => ({
  // A timeout of 0 (pool_timeout=0, or connect_timeout=0 without pool_timeout) turns pg-pool's acquire
  // timeout off, and Prisma rejects maxWait <= 0, so fall back to the default bound; Prisma is then the
  // only limit on the wait, as it was before this existed.
  // Capped at Node's timer limit: above it, setTimeout fires after 1 ms and abandons every start.
  maxWait: Math.min(
    (poolAcquireTimeoutMillis > 0 ? poolAcquireTimeoutMillis : DEFAULT_POOL_ACQUIRE_TIMEOUT_MS) +
      TRANSACTION_MAX_WAIT_HEADROOM_MS,
    MAX_TIMER_MS
  ),
  timeout: APP_TRANSACTION_TIMEOUT_MS,
});

/**
 * Everything the app's PrismaClient is constructed with, shared with the integration harness so both
 * clients run with the same pool settings and transaction budgets.
 *
 * The idle-transaction backstop — Postgres ending a session left idle inside an open transaction, which
 * releases its locks and the connection slot — is deliberately *not* set here. It travels as a startup
 * parameter, and Postgres below 9.6 and poolers that do not list it in `ignore_startup_parameters` refuse
 * the whole connection rather than ignore it, so an install that never asked for it must not receive it.
 * An operator opts in through `DATABASE_URL`; see `resolveIdleInTransactionSessionTimeout`.
 */
export const createAppPrismaClientOptions = (databaseUrl?: string) => {
  const { adapter, poolAcquireTimeoutMillis } = createPrismaPgAdapter(databaseUrl);

  return {
    adapter,
    omit: PRISMA_GLOBAL_OMIT,
    transactionOptions: getAppTransactionOptions(poolAcquireTimeoutMillis),
  };
};
