import type { ZodType } from "zod";
import { JOBS_QUEUE_NAME, type TJobsQueueName } from "@/src/constants";
import type { TResponsePipelineJobData } from "@/src/types";

export interface JobExecutionContext {
  attempt: number;
  jobId: string;
  jobName: string;
  maxAttempts: number;
  queueName: string;
  /**
   * True once this process has been told to stop (the host's signal, or the runtime starting to close).
   * A long handler finishes the unit of work it is on, then returns `putJobBackFirst()` so another
   * process continues it (ADR 0088). The runtime always passes it; a handler called outside the
   * runtime (a Test run inside a request) may get none, which reads as "not stopping".
   */
  isStopping?: () => boolean;
}

/**
 * What a handler may return instead of finishing its job (ADR 0087, 0088). Either puts the job back in
 * its queue without using up one of its attempts: `later` into the delayed set for `delayMs`, `front` at
 * the head of the waiting line. The runtime moves it with the job's lock, so no other worker can take
 * it in between.
 */
export type JobPutBack =
  | { readonly putBack: "later"; readonly delayMs: number }
  | { readonly putBack: "front" };

/** Put the job back for another try after `delayMs`, without using up an attempt. */
export const putJobBackLater = (delayMs: number): JobPutBack => ({ putBack: "later", delayMs });

/**
 * Put the job back at the front of the line, without using up an attempt. A process that is stopping
 * takes no further job from that queue afterwards, so another process picks it up.
 */
export const putJobBackFirst = (): JobPutBack => ({ putBack: "front" });

export interface EnqueuedJob {
  jobId: string;
  jobName: string;
  queueName: string;
}

export type JobHandler<TData> = (data: TData, context: JobExecutionContext) => Promise<void | JobPutBack>;

export type JobHandlerOverrides = Partial<Record<string, JobHandler<unknown>>>;

export interface BackgroundJobDefinition<TData> {
  handle: JobHandler<TData>;
  name: string;
  /** The queue the job is produced to and consumed from. Omitted means the default `background-jobs`. */
  queueName?: TJobsQueueName;
  schema: ZodType<TData>;
}

export interface AnyBackgroundJobDefinition {
  handle: JobHandler<unknown>;
  name: string;
  queueName: TJobsQueueName;
  schema: ZodType;
}

export const toAnyBackgroundJobDefinition = <TData>(
  definition: BackgroundJobDefinition<TData>
): AnyBackgroundJobDefinition => ({
  handle: async (data, context) => await definition.handle(data as TData, context),
  name: definition.name,
  queueName: definition.queueName ?? JOBS_QUEUE_NAME,
  schema: definition.schema,
});

/**
 * Engine-neutral seam for enqueueing from request scope. Only the paths the app actually calls live
 * here: recurring schedules are registered at boot through the `recurringJobs` handles, and the
 * remaining one-shot enqueues use the exported `enqueue*Job` functions directly.
 */
export interface BackgroundJobProducer {
  enqueueResponsePipeline: (data: TResponsePipelineJobData) => Promise<EnqueuedJob>;
}
