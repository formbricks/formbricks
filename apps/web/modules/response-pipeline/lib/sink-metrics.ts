import { type Histogram, metrics } from "@opentelemetry/api";

/** One independent destination a response pipeline job sends to. */
export type TPipelineSink =
  | "google_sheets"
  | "slack"
  | "airtable"
  | "notion"
  | "feedback_source"
  | "follow_ups"
  | "notification_emails"
  | "meter_event";

export type TPipelineSinkOutcome = "success" | "failure";

let duration: Histogram | undefined;

// `metrics.getMeter()` hands back a proxy that binds to the SDK's provider once `instrumentation-node.ts`
// has registered it and stays a no-op otherwise, so recording is safe with metrics export disabled.
const getDurationHistogram = (): Histogram => {
  duration ??= metrics
    .getMeter("formbricks.response_pipeline")
    .createHistogram("formbricks.response_pipeline.sink.duration", {
      description: "Wall-clock duration of one response pipeline sink, by sink and outcome",
      unit: "ms",
    });
  return duration;
};

/**
 * What a sink reports about one run. `skipped` means it had nothing to send (no feedback source, no Stripe
 * customer), so no sample is recorded and the histogram holds only real provider calls.
 */
export type TPipelineSinkResult = TPipelineSinkOutcome | "skipped";

/**
 * Runs one sink and records how long it took. `outcomeOf` reads the outcome from the sink's result, for a
 * sink that catches its own failures; a throw is always a failure and is rethrown. Attributes stay
 * low-cardinality: the sink and the outcome, never a workspace, survey or response id.
 */
export const measurePipelineSink = async <T>(
  sink: TPipelineSink,
  run: () => Promise<T>,
  outcomeOf: (result: T) => TPipelineSinkResult = () => "success"
): Promise<T> => {
  const startedAt = performance.now();
  let outcome: TPipelineSinkResult = "failure";
  try {
    const result = await run();
    outcome = outcomeOf(result);
    return result;
  } finally {
    if (outcome !== "skipped") {
      getDurationHistogram().record(performance.now() - startedAt, { sink, outcome });
    }
  }
};
