import type { JobHandler, JobHandlerOverrides } from "@formbricks/jobs";

/**
 * Adapts an app handler to the worker's override signature. The worker validates the payload against
 * the job's schema before dispatching, so this is the single place where that already-checked value is
 * narrowed — rather than one unchecked cast per job.
 *
 * What the handler returns is passed on: a request to put its job back (`putJobBackLater`,
 * `putJobBackFirst`, ADR 0087/0088) is read by the runtime from the override's result, and dropping it
 * completed a run that had asked to wait behind its organization's cap.
 */
export const toJobHandlerOverride =
  <TData>(handler: JobHandler<TData>): NonNullable<JobHandlerOverrides[string]> =>
  (data, context) =>
    handler(data as TData, context);
