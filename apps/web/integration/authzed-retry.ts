/**
 * SpiceDB's memory-protection middleware answers `ResourceExhausted` (`authzed_overloaded`) while its
 * heap is at the limit. The product client already retries that three times; this is the harness's own
 * bounded second line, for the burst a fixture reconcile can hit between two test files. It is no cure
 * for a SpiceDB that has genuinely run out of memory: that one answers every request the same way until
 * it is resized (ENG-8015, `scripts/start-authzed-ci.sh`), and the error below names it so the next
 * reader does not have to dig the code out of the SpiceDB log.
 */
export const OVERLOAD_RETRY_ATTEMPTS = 3;
export const OVERLOAD_RETRY_BASE_DELAY_MS = 500;

/** The `code` the product's AuthZed error taxonomy gives a `ResourceExhausted` answer. */
const OVERLOADED_CODE = "authzed_overloaded";

/**
 * The slice of a backfill result this helper reads. Declared here, rather than picked from
 * `TAuthzedBackfillResult`, because `lib/authzed/backfill-boundary.test.ts` keeps the backfill module out
 * of everything but the operator tooling; `runAuthzedBackfill`'s result satisfies it structurally.
 */
type TReconcileOutcome = Readonly<{
  counters: Readonly<{ failed: number }>;
  failures: ReadonlyArray<Readonly<{ code: string }>>;
  scope: string;
}>;

const sleepFor = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Failures present, and every one an overload: anything else is a real failure to surface. The reported
 * list is capped while the counter is not, so a list shorter than the counter hides failures of unknown
 * code, and those are never retried.
 */
const isOnlyOverload = ({ counters, failures }: TReconcileOutcome): boolean =>
  failures.length > 0 &&
  failures.length === counters.failed &&
  failures.every(({ code }) => code === OVERLOADED_CODE);

const describeFailure = ({ counters, failures, scope }: TReconcileOutcome, attempts: number): string => {
  const codes = [...new Set(failures.map(({ code }) => code))].join(", ") || "none reported";
  return `AuthZed integration fixture reconciliation failed (scope ${scope}, ${counters.failed} failed, codes: ${codes}, ${attempts} attempt${attempts === 1 ? "" : "s"})`;
};

/**
 * Runs one applying reconcile and returns its result once nothing failed. Retries, with exponential
 * backoff, only while every reported failure is an overload; any other failure, or the retry budget
 * running out, throws at once with the failure codes in the message.
 */
export const reconcileUntilNotOverloaded = async (
  apply: () => Promise<TReconcileOutcome>,
  sleep: (ms: number) => Promise<void> = sleepFor
): Promise<TReconcileOutcome> => {
  for (let attempt = 1; ; attempt++) {
    const outcome = await apply(); // NOSONAR: each attempt must finish before the next one starts
    if (outcome.counters.failed === 0) return outcome;
    if (!isOnlyOverload(outcome) || attempt > OVERLOAD_RETRY_ATTEMPTS) {
      throw new Error(describeFailure(outcome, attempt));
    }
    await sleep(OVERLOAD_RETRY_BASE_DELAY_MS * 2 ** (attempt - 1)); // NOSONAR: backoff between attempts
  }
};
