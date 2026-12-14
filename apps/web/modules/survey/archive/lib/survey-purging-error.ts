import { OperationNotAllowedError } from "@formbricks/types/errors";

/**
 * A restore refused because the archive purge has started deleting the survey (`Survey.purgingAt` is set).
 * The purge deletes in batches, so part of the survey's data is already gone and can't come back. The
 * message is written for the caller: the v3 restore operation returns it as the problem's detail.
 */
export class SurveyPurgingError extends OperationNotAllowedError {
  constructor(readonly surveyId: string) {
    super("This survey is being permanently deleted and can't be restored.");
    this.name = "SurveyPurgingError";
  }
}
