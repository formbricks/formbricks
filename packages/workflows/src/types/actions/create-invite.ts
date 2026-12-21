import { z } from "zod";
import { ZWorkflowNodeBase } from "../common";
import { WORKFLOW_ACTIONS } from "./enum";

/**
 * Create invite action (ADR 0080, spec 5.3): makes one survey invite through the invites API's create
 * operation and gives later steps `steps.<id>.surveyInviteLink`, `surveyInviteId`, `contactId`,
 * `contactEmail` (the contact's email attribute, so a Schedule run can email the contact), `isContactFound`
 * (whether the contact the step names was found, so a condition can branch on it) and `isNewInvite`.
 * It sends nothing. Only the survey is required; it is picked from a list and never a Variable, so a
 * payload can steer the invite's values but never which survey it opens.
 *
 * Text settings take Variables as recall tokens (`#recall:payload.order.id/fallback:#`), filled in when
 * the step runs. A run never stores the link (ADR 0081): the runner masks its token wherever a step
 * records it.
 */

/** Every limit of the step's settings, in one place (spec 5.3, "Limits"). */
export const WORKFLOW_CREATE_INVITE_LIMITS = {
  /** An Embedded Data value, a link parameter value, the contact value and the external reference, before Variables are filled in. */
  maxTextBytes: 2 * 1024,
  /** Embedded Data rows: one per field of the survey; a survey has far fewer. */
  maxEmbeddedDataRows: 100,
  /** Extra link parameters. */
  maxLinkParameters: 30,
  /** Days in "after a number of days". */
  minExpiryDays: 1,
  maxExpiryDays: 3650,
  /** The finished link, its link parameters included; over it the step fails. */
  maxLinkBytes: 2 * 1024,
} as const;

/**
 * The keys an extra link parameter may have (ADR 0080): the link survey's own URL parameters an invite
 * doesn't already answer, plus "Prefill answer" (`prefill`, with the question it fills). A list can grow
 * later; free text could not be taken back.
 */
export const WORKFLOW_INVITE_LINK_PARAMETER_KEYS = [
  "lang",
  "startAt",
  "skipPrefilled",
  "source",
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_term",
  "utm_content",
  "country",
] as const;
export type TWorkflowInviteLinkParameterKey = (typeof WORKFLOW_INVITE_LINK_PARAMETER_KEYS)[number];

/** The link parameter that prefills one question's answer; its URL key is the question's id. */
export const WORKFLOW_INVITE_PREFILL_KEY = "prefill";

/** The outputs later steps read as `steps.<id>.<output>`. */
/** Named for the survey invite, so an agent reading `steps.<id>.surveyInviteLink` can't take it for a member invite. */
export const WORKFLOW_CREATE_INVITE_OUTPUTS = [
  "surveyInviteLink",
  "surveyInviteId",
  "contactId",
  "contactEmail",
  "isContactFound",
  "isNewInvite",
] as const;
export type TWorkflowCreateInviteOutput = (typeof WORKFLOW_CREATE_INVITE_OUTPUTS)[number];

const utf8Bytes = (value: string): number => new TextEncoder().encode(value).length;

const ZTemplateText = (what: string) =>
  z.string().refine((value) => utf8Bytes(value) <= WORKFLOW_CREATE_INVITE_LIMITS.maxTextBytes, {
    message: `${what} can be at most ${WORKFLOW_CREATE_INVITE_LIMITS.maxTextBytes.toString()} bytes`,
  });

export const ZWorkflowCreateInviteEmbeddedData = z.object({
  field: z.string().min(1).max(255).describe("The name of an Embedded Data field of the step's survey."),
  value: ZTemplateText("An Embedded Data value").describe(
    "Text that may insert Variables. A row that fills in empty is left off the invite; a value that is one Variable and nothing else keeps its type (a number stays a number)."
  ),
});
export type TWorkflowCreateInviteEmbeddedData = z.infer<typeof ZWorkflowCreateInviteEmbeddedData>;

export const ZWorkflowCreateInviteContactBy = z.enum(["id", "email", "userId"]);
export type TWorkflowCreateInviteContactBy = z.infer<typeof ZWorkflowCreateInviteContactBy>;

export const ZWorkflowCreateInviteContact = z
  .object({
    by: ZWorkflowCreateInviteContactBy.describe(
      "How the value names the contact: its ID, its email, or its user ID."
    ),
    value: ZTemplateText("The contact value").describe("Text that may insert Variables."),
  })
  .describe(
    "The contact the invite and its response belong to, looked up in the workspace's contact directory. Needs the contacts licence."
  );
export type TWorkflowCreateInviteContact = z.infer<typeof ZWorkflowCreateInviteContact>;

export const ZWorkflowCreateInviteOnContactNotFound = z
  .enum(["reject", "createWithoutContact"])
  .describe(
    "reject (the default): no matching contact fails the step. createWithoutContact: the invite is made without a contact."
  );

export const ZWorkflowCreateInviteExpiry = z
  .union([
    z.object({ type: z.literal("never") }),
    z.object({
      type: z.literal("afterDays"),
      days: z
        .number()
        .int()
        .min(WORKFLOW_CREATE_INVITE_LIMITS.minExpiryDays)
        .max(WORKFLOW_CREATE_INVITE_LIMITS.maxExpiryDays)
        .describe("Days counted from the moment the step runs."),
    }),
    z.object({
      type: z.literal("onDate"),
      date: z.iso.datetime({ offset: true }).describe("An exact moment, with an offset."),
    }),
    z.object({
      type: z.literal("fromVariable"),
      value: ZTemplateText("The expiry").describe(
        "Text that inserts a Variable holding a full time with an offset, such as 2026-12-31T23:59:00+01:00. A bare date fails the step."
      ),
    }),
  ])
  .describe(
    "When the invite link stops opening. An external reference that already has an invite keeps its own."
  );
export type TWorkflowCreateInviteExpiry = z.infer<typeof ZWorkflowCreateInviteExpiry>;

const LINK_PARAMETER_VALUE_DESCRIPTION =
  "Text that may insert Variables, URL-encoded by the step. A value that fills in empty leaves its parameter off.";

const LINK_PARAMETER_KEY_MESSAGE = `A link parameter key is one of ${[...WORKFLOW_INVITE_LINK_PARAMETER_KEYS, WORKFLOW_INVITE_PREFILL_KEY].join(", ")}. A value for an Embedded Data field belongs in embeddedData, where it stays private.`;

// Keyed on `key`, so a known key's other problems are named as they are and an unknown key gets the list.
export const ZWorkflowInviteLinkParameter = z.discriminatedUnion(
  "key",
  [
    z.object({
      key: z.enum(WORKFLOW_INVITE_LINK_PARAMETER_KEYS),
      value: ZTemplateText("A link parameter value").describe(LINK_PARAMETER_VALUE_DESCRIPTION),
    }),
    z.object({
      key: z.literal(WORKFLOW_INVITE_PREFILL_KEY),
      questionId: z
        .string()
        .min(1)
        .max(255)
        .describe("The question of the step's survey this answer prefills."),
      value: ZTemplateText("A link parameter value").describe(LINK_PARAMETER_VALUE_DESCRIPTION),
    }),
  ],
  { error: LINK_PARAMETER_KEY_MESSAGE }
);
export type TWorkflowInviteLinkParameter = z.infer<typeof ZWorkflowInviteLinkParameter>;

/** The URL parameter name a link parameter is sent as: its key, or the question's id for a prefill. */
export const getWorkflowInviteLinkParameterName = (parameter: TWorkflowInviteLinkParameter): string =>
  parameter.key === WORKFLOW_INVITE_PREFILL_KEY ? parameter.questionId : parameter.key;

export const ZWorkflowCreateInviteActionConfig = z
  .object({
    surveyId: z
      .union([z.literal(""), z.cuid2()])
      .describe(
        "A link survey of this workflow's workspace, picked from a list; never a Variable. Empty in a draft."
      ),
    distributionId: z
      .union([z.literal(""), z.cuid2()])
      .default("")
      .describe(
        "The survey's Link the invite belongs to, picked from a list; never a Variable. Empty in a draft. A step saved before distributions has none and makes its invites on the survey's Survey link."
      ),
    embeddedData: z
      .array(ZWorkflowCreateInviteEmbeddedData)
      .max(WORKFLOW_CREATE_INVITE_LIMITS.maxEmbeddedDataRows)
      .default([])
      .superRefine((rows, ctx) => {
        // The invite matches a field case-insensitively, so two spellings would fill one field.
        const seen = new Set<string>();
        for (const [index, { field }] of rows.entries()) {
          const folded = field.toLowerCase();
          if (seen.has(folded)) {
            ctx.addIssue({
              code: "custom",
              message: `Embedded Data field ${field} is set twice`,
              path: [index, "field"],
            });
          }
          seen.add(folded);
        }
      })
      .describe(
        "Values the invite's response starts with, one row per field. Stored with the invite, never in the link."
      ),
    contact: ZWorkflowCreateInviteContact.nullable().default(null),
    onContactNotFound: ZWorkflowCreateInviteOnContactNotFound.default("reject"),
    externalReference: ZTemplateText("The external reference")
      .default("")
      .describe(
        "Your own ID for the occasion, text that may insert Variables. A survey has one invite per external reference: a run with the same one gets the existing invite back, unchanged. Empty: every run makes a new invite."
      ),
    expiry: ZWorkflowCreateInviteExpiry.default({ type: "never" }),
    linkParameters: z
      .array(ZWorkflowInviteLinkParameter)
      .max(WORKFLOW_CREATE_INVITE_LIMITS.maxLinkParameters)
      .default([])
      .superRefine((parameters, ctx) => {
        const seen = new Set<string>();
        for (const [index, parameter] of parameters.entries()) {
          const name = getWorkflowInviteLinkParameterName(parameter);
          if (seen.has(name)) {
            ctx.addIssue({
              code: "custom",
              message:
                parameter.key === WORKFLOW_INVITE_PREFILL_KEY
                  ? `Question ${name} is prefilled twice`
                  : `Link parameter ${name} is used twice`,
              path: [index, "key"],
            });
          }
          seen.add(name);
        }
      })
      .describe(
        "Added to the invite link when the step runs, each key once (a prefill once per question). Anyone holding the link can read and change them."
      ),
  })
  .describe("Create invite action config.");
export type TWorkflowCreateInviteActionConfig = z.infer<typeof ZWorkflowCreateInviteActionConfig>;

export const ZWorkflowCreateInviteActionNode = ZWorkflowNodeBase.extend({
  type: z.literal("action"),
  actionType: z.literal(WORKFLOW_ACTIONS.CREATE_INVITE),
  config: ZWorkflowCreateInviteActionConfig,
});
export type TWorkflowCreateInviteActionNode = z.infer<typeof ZWorkflowCreateInviteActionNode>;
