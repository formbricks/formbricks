/**
 * A rough planning figure, not a measurement: about 5 minutes per 1,000 open text feedback records on
 * production infrastructure (discovery plus classification through the LLM provider). Observed in a
 * test env: 420 records took about 5 minutes on Gemini 2.5 Flash. Never less than 5 minutes, since
 * queueing and the first batches dominate small datasets.
 */
const MINUTES_PER_THOUSAND_RECORDS = 5;
const MINIMUM_MINUTES = 5;

/** Whole minutes a Refresh or a new taxonomy roughly takes for this many records. */
export const estimateTopicProcessingMinutes = (recordCount: number): number =>
  Math.max(MINIMUM_MINUTES, Math.ceil((Math.max(0, recordCount) / 1000) * MINUTES_PER_THOUSAND_RECORDS));

/**
 * The estimate as it is said: whole minutes under an hour, otherwise hours to the nearest half hour.
 */
export const estimateTopicProcessingDuration = (
  recordCount: number
): { unit: "minutes" | "hours"; count: number } => {
  const minutes = estimateTopicProcessingMinutes(recordCount);
  return minutes < 60
    ? { unit: "minutes", count: minutes }
    : { unit: "hours", count: Math.round(minutes / 30) / 2 };
};
