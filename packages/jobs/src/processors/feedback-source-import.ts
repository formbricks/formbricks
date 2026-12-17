import { createMissingOverrideHandler } from "@/src/processors/missing-override";
import type { TFeedbackSourceImportJobData } from "@/src/types";

/**
 * Default handle for `feedback-source-import.process`. The import lives in `apps/web` and is registered as
 * a runtime override (ENG-7975); this fallback only runs when no override is wired, so it logs and throws
 * rather than silently dropping the import.
 */
export const processFeedbackSourceImportJob = createMissingOverrideHandler<TFeedbackSourceImportJobData>(
  "feedback source import",
  (data) => ({
    feedbackSourceId: data.feedbackSourceId,
    surveyId: data.surveyId,
    workspaceId: data.workspaceId,
  })
);
