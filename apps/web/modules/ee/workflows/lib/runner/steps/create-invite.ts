import "server-only";
import { type TWorkflowCreateInviteActionConfig, WORKFLOW_SECRET_MASK } from "@formbricks/workflows";
import type { InvalidParam } from "@/app/api/v3/lib/response";
import { SURVEY_INVITE_TOKEN_LENGTH } from "@/modules/survey-invites/lib/token";
import {
  type TFilledCreateInvite,
  buildCreateInviteLink,
  describeTemplateVariables,
  fillCreateInviteStep,
  isCreateInviteLinkTooLong,
} from "../../create-invite/fill";
import type { TWorkflowInviteOutcome } from "../../create-invite/invite-effects";
import { getInviteLinkToken } from "../invite-links";
import type { WorkflowStepExecutor, WorkflowStepOutcome } from "./types";

/**
 * The step's errors (spec 5.3, "What fails at run time"), in the wording of the Part 3 UI mock. Each names
 * the field or the Variable, never the value, and says no invite was created. Stored as English text like
 * every run error.
 */
const NO_INVITE = "No invite was created.";

const CONTACT_KIND: Record<NonNullable<TWorkflowCreateInviteActionConfig["contact"]>["by"], string> = {
  id: "contact ID",
  email: "email",
  userId: "user ID",
};

export const CREATE_INVITE_ERRORS = {
  surveyMissing: `The survey no longer exists in this workspace. ${NO_INVITE}`,
  surveyRestricted: `The survey is restricted to some people, so a workflow can't make invites for it. ${NO_INVITE}`,
  surveyNotLink: `The survey is no longer a link survey, and only a link survey takes invites. ${NO_INVITE}`,
  surveyArchived: `The survey is archived, and an archived survey takes no new invites. ${NO_INVITE}`,
  linkMissing: `The step's Link is no longer one of the survey's Links. Pick another Link on the step. ${NO_INVITE}`,
  linkArchived: `The step's Link is archived, and an archived Link takes no new invites. ${NO_INVITE}`,
  contactsNotEntitled: `This step ties its invite to a contact, and your plan no longer includes Contacts. ${NO_INVITE}`,
  embeddedDataTooLarge: `The filled-in Embedded Data is over 16 KB. ${NO_INVITE}`,
  linkTooLong: `The invite link with its link parameters is over 2 KB. Shorten the link parameters' values. ${NO_INVITE}`,
  failed: `The invite could not be created because of an error in Formbricks. ${NO_INVITE}`,
} as const;

const contactNotFound = (contact: NonNullable<TWorkflowCreateInviteActionConfig["contact"]>): string => {
  const source = describeTemplateVariables(contact.value);
  const kind = CONTACT_KIND[contact.by];
  const where = source ? `the ${kind} in ${source}` : `the ${kind} set on the step`;
  return `No contact has ${where}, so no invite was created. To create the invite without a contact in this case, turn on "Create invite even when contact isn't found" on the step.`;
};

const fieldName = (issue: InvalidParam): string => issue.name.split(".").slice(2).join(".");

/** One refused row's first issue, as the step says it. */
const describeRowIssue = (issue: InvalidParam, config: TWorkflowCreateInviteActionConfig): string => {
  const [, setting] = issue.name.split(".");
  switch (setting) {
    case "contact":
      return config.contact ? contactNotFound(config.contact) : CREATE_INVITE_ERRORS.failed;
    case "externalReference": {
      const source = describeTemplateVariables(config.externalReference);
      const from = source ? ` from ${source}` : "";
      return `The external reference${from} is not valid: ${issue.reason} ${NO_INVITE}`;
    }
    case "expiresAt": {
      if (config.expiry.type === "fromVariable") {
        const source = describeTemplateVariables(config.expiry.value) ?? "the step";
        return `The expiry from ${source} is not later than the time the step ran. ${NO_INVITE}`;
      }
      return `The expiry date set on the step is not later than the time the step ran. ${NO_INVITE}`;
    }
    case "embeddedData": {
      if (!fieldName(issue)) return CREATE_INVITE_ERRORS.embeddedDataTooLarge;
      if (issue.reason.includes("can't be stored")) {
        return `The value filled in for the Embedded Data field "${fieldName(issue)}" can't be stored in it. ${NO_INVITE}`;
      }
      return `The Embedded Data field "${fieldName(issue)}" was removed from the survey or locked after this workflow was enabled. ${NO_INVITE}`;
    }
    default:
      return CREATE_INVITE_ERRORS.failed;
  }
};

const describeRefusal = (
  outcome: Exclude<TWorkflowInviteOutcome, { kind: "created" } | { kind: "would_create" }>,
  config: TWorkflowCreateInviteActionConfig
): string => {
  if (outcome.kind === "survey_missing") return CREATE_INVITE_ERRORS.surveyMissing;
  if (outcome.kind === "survey_restricted") return CREATE_INVITE_ERRORS.surveyRestricted;
  const { result } = outcome;
  const { reason } = result;
  switch (reason) {
    case "survey_not_link":
      return CREATE_INVITE_ERRORS.surveyNotLink;
    case "survey_archived":
      return CREATE_INVITE_ERRORS.surveyArchived;
    case "distribution_not_found":
    case "distribution_not_link":
      return CREATE_INVITE_ERRORS.linkMissing;
    case "distribution_archived":
      return CREATE_INVITE_ERRORS.linkArchived;
    case "contacts_not_entitled":
      return CREATE_INVITE_ERRORS.contactsNotEntitled;
    case "invalid_rows":
      return describeRowIssue(result.issues[0], config);
    case "too_many_rows":
      return CREATE_INVITE_ERRORS.failed;
  }
  throw new Error("Unhandled invite refusal", { cause: reason satisfies never });
};

/** The link as a run may keep it: its token masked (ADR 0081). A Test run's placeholder is no secret. */
const toKeptLink = (link: string): string => {
  const token = getInviteLinkToken(link);
  return token ? link.replace(token, WORKFLOW_SECRET_MASK) : link;
};

const fail = (error: string): WorkflowStepOutcome => ({
  status: "failed",
  error,
  output: {},
  retryable: false,
});

/**
 * Runs a Create invite step (ADR 0080, spec 5.3): fills its settings from the run, runs the invites API's
 * create operation with one row (`source: workflow`, this workflow's ID), and gives later steps
 * `steps.<id>.surveyInviteLink` (with the step's link parameters), `surveyInviteId`, `contactId`, `contactEmail` and `isNewInvite`. It sends
 * nothing and writes no audit event.
 *
 * Any refusal fails the step for good and so the run (`failsForGood`), and a step cut off in the middle is
 * never run again (`hasEffects`), so a retry can't make a second invite. The log row keeps what was filled
 * in and the link with its token masked, never the link (ADR 0081): a retried job rebuilds it from the
 * invite (`restoreInviteLinks`). In a Test run (ADR 0049) the effect only checks, and later steps get the
 * placeholder link.
 */
/**
 * What a step that made, found or would make its invite hands on: its saved output (no link, the token
 * masked) and its Variables.
 */
const toCreateInviteSucceeded = ({
  config,
  outcome,
  link,
  externalReference,
  embeddedData,
}: {
  config: TWorkflowCreateInviteActionConfig;
  outcome: Extract<TWorkflowInviteOutcome, { kind: "created" } | { kind: "would_create" }>;
  link: string;
  externalReference: TFilledCreateInvite["externalReference"];
  embeddedData: TFilledCreateInvite["embeddedData"];
}): WorkflowStepOutcome => {
  const inviteId = outcome.kind === "created" ? outcome.inviteId : outcome.existingInviteId;
  const created = outcome.kind === "created" ? outcome.created : outcome.existingInviteId === null;
  // Whether the invite has the contact the step names; null when it names none. False only when the
  // contact wasn't found and the step was told to make the invite anyway, so a condition can branch on it.
  const contactFound = config.contact ? outcome.contactId !== null : null;
  const output = {
    surveyId: config.surveyId,
    inviteId,
    created,
    contactId: outcome.contactId,
    // Kept so a resumed run gets it back; run detail doesn't show it.
    contactEmail: outcome.contactEmail,
    contactFound,
    externalReference: externalReference ?? null,
    expiresAt: outcome.expiresAt?.toISOString() ?? null,
    link: toKeptLink(link),
    embeddedData,
  };
  return {
    status: "succeeded",
    error: null,
    output,
    variables: {
      surveyInviteLink: link,
      isNewInvite: created,
      ...(inviteId === null ? {} : { surveyInviteId: inviteId }),
      ...(outcome.contactId === null ? {} : { contactId: outcome.contactId }),
      ...(outcome.contactEmail === null ? {} : { contactEmail: outcome.contactEmail }),
      ...(contactFound === null ? {} : { isContactFound: contactFound }),
    },
  };
};

export const createInviteStepExecutor: WorkflowStepExecutor<"create_invite"> = {
  hasEffects: true,
  failsForGood: true,
  describeInput: (node) => ({ surveyId: node.config.surveyId }),
  execute: async ({ node, context, environment, effects }): Promise<WorkflowStepOutcome> => {
    const { config } = node;
    const organizationId = environment.rateLimit.organizationId;
    if (config.surveyId === "") return fail(CREATE_INVITE_ERRORS.surveyMissing);
    if (!organizationId) return fail(CREATE_INVITE_ERRORS.failed);

    const filled = fillCreateInviteStep(config, context, new Date());
    if (!filled.ok) return fail(filled.error);
    const { linkQuery, embeddedData, contact, externalReference, expiresAt } = filled.filled;

    // Checked before any invite is made: the token's length is fixed, so the finished link's is known.
    const sampleLink = buildCreateInviteLink(
      `${environment.publicDomain}/i/${"x".repeat(SURVEY_INVITE_TOKEN_LENGTH)}`,
      linkQuery
    );
    if (isCreateInviteLinkTooLong(sampleLink)) return fail(CREATE_INVITE_ERRORS.linkTooLong);

    let outcome: TWorkflowInviteOutcome;
    try {
      outcome = await effects.createSurveyInvite({
        workspaceId: environment.workspaceId,
        organizationId,
        workflowId: environment.workflowId,
        surveyId: config.surveyId,
        // A step saved before distributions has no Link: its invites go on the survey's Survey link.
        distributionId: config.distributionId === "" ? null : config.distributionId,
        row: {
          embeddedData,
          ...(contact ? { contact } : {}),
          ...(externalReference === undefined ? {} : { externalReference }),
          ...(expiresAt === undefined ? {} : { expiresAt }),
        },
        onContactNotFound: config.onContactNotFound,
      });
    } catch {
      return fail(CREATE_INVITE_ERRORS.failed);
    }
    if (outcome.kind !== "created" && outcome.kind !== "would_create") {
      return fail(describeRefusal(outcome, config));
    }

    return toCreateInviteSucceeded({
      config,
      outcome,
      link: buildCreateInviteLink(outcome.bareLink, linkQuery),
      externalReference,
      embeddedData,
    });
  },
  // The stored link is masked; the runner rebuilds the real one from the invite before a step uses it.
  variablesFromOutput: (output) => {
    const link = typeof output.link === "string" ? output.link : null;
    let linkVariable = {};
    if (link !== null) {
      linkVariable = link.includes(WORKFLOW_SECRET_MASK) ? { maskedLink: link } : { surveyInviteLink: link };
    }
    return {
      ...(typeof output.inviteId === "string" ? { surveyInviteId: output.inviteId } : {}),
      ...(typeof output.contactId === "string" ? { contactId: output.contactId } : {}),
      ...(typeof output.contactEmail === "string" ? { contactEmail: output.contactEmail } : {}),
      ...(typeof output.contactFound === "boolean" ? { isContactFound: output.contactFound } : {}),
      ...(typeof output.created === "boolean" ? { isNewInvite: output.created } : {}),
      ...linkVariable,
    };
  },
};
