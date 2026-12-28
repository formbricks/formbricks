import type { WorkflowApiContext } from "@formbricks/workflows/server";
import { loggableError } from "@/lib/utils/loggable-error";

type TWorkflowsLogger = WorkflowApiContext["logger"];

/** The keys the package logs a caught error under. */
const ERROR_KEYS = ["error", "err"] as const;

/**
 * Scrub errors from the workflow problem mapper. Handler logs already contain the fields from
 * `loggableError` and pass through unchanged.
 */
export const toWorkflowsLogger = (log: TWorkflowsLogger): TWorkflowsLogger => {
  const scrub = (fields: object): object => {
    if (!ERROR_KEYS.some((key) => key in fields)) return fields;
    const rest: Record<string, unknown> = { ...fields };
    let loggable = {};
    for (const key of ERROR_KEYS) {
      if (!(key in rest)) continue;
      loggable = { ...loggable, ...loggableError(rest[key]) };
      delete rest[key];
    }
    return { ...rest, ...loggable };
  };
  return {
    warn: (fields, message) => log.warn(scrub(fields), message),
    error: (fields, message) => log.error(scrub(fields), message),
  };
};
