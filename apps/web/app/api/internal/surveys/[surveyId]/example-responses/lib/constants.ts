/**
 * Limits of the example-responses route. A generation runs up to three LLM calls at once and can take
 * minutes, so these bound how many run at the same time, which the per-user rate limit (1 per minute)
 * does not: a job still running after a minute does not count against it.
 */

/**
 * Generations one server process runs at once, across all users: at most 4 × 3 = 12 LLM calls in flight
 * per pod. Generating examples is a one-off per survey, so this sits far above real use.
 */
export const EXAMPLE_RESPONSES_MAX_IN_FLIGHT = 4;

/** Generations one user runs at once on a server process: the summary page starts one at a time. */
export const EXAMPLE_RESPONSES_MAX_IN_FLIGHT_PER_USER = 1;

/** `Retry-After` when every slot is taken: a generation takes up to a few minutes. */
export const EXAMPLE_RESPONSES_RETRY_AFTER_SECONDS = 60;
