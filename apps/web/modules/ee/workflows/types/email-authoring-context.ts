import type { TSurvey } from "@formbricks/types/surveys/types";
import type { TUserLocale } from "@formbricks/types/user";
import type { TFollowUpEmailToUser } from "@/modules/survey/editor/types/survey-follow-up";

/**
 * Data the workflow `send_email` inspector form needs to author an email with survey Follow-Ups
 * parity. Resolved server-side and threaded to the client editor as props (see
 * `getWorkflowEmailAuthoringContext`). `survey` is `null` when no survey is bound / it was deleted.
 */
export interface TWorkflowEmailAuthoringContext {
  survey: TSurvey | null;
  teamMemberDetails: TFollowUpEmailToUser[];
  userEmail: string;
  mailFrom: string;
  locale: TUserLocale;
  /** The organization has the contacts licence: the @ picker then lists `response.contactId` (ADR 0076). */
  isContactsEnabled: boolean;
  /** The organization's display time zone, UTC when none is set: a Create invite step's picked expiry date reads in it. */
  displayTimeZone: string;
  /**
   * The workspace's contact directory, where a Create survey invite step looks its contact up, with the
   * Directories settings page for owners and managers. Null without the contacts licence or a directory.
   */
  contactDirectory: { name: string; settingsHref: string | null } | null;
  /** How long a waiting HTTP request step waits for its response (`WORKFLOW_HTTP_REQUEST_TIMEOUT_MS`), in seconds. */
  httpRequestTimeoutSeconds: number;
}
