import { z } from "zod";
import { ZWorkflowDataRef, ZWorkflowNodeBase } from "../common";
import { WORKFLOW_ACTIONS } from "./enum";

/**
 * Send-email action config, 1:1 field parity with survey Follow-ups (`ZSurveyFollowUpAction`). The
 * runtime renders it exactly like Follow-ups:
 *  - `to`: a literal email address OR the element id of a survey question / hidden field whose answer
 *    holds the respondent's email (contact-info elements resolve index `[2]`). A *literal* address
 *    must belong to someone who can access the workflow's workspace — enable/test reject one who
 *    cannot and the runner refuses to send to them, so a workflow cannot forward response data to an
 *    arbitrary external inbox (ENG-2029) or to someone whose access was revoked (ENG-2186). An
 *    element-id `to` resolves to the respondent's own address and is never allowlist-checked.
 *  - `body`: HTML with recall tokens (`#recall:[elementId]/fallback:x#`) expanded against the response,
 *    then sanitized to a narrow allowlist and wrapped in the branded Follow-ups email template. A
 *    Create invite step's link (`#recall:steps.<stepId>.surveyInviteLink/fallback:#`) is sent as a clickable
 *    address, or, as a link's whole target (`<a href="#recall:…">text</a>`), behind the author's text.
 *  - `subject`: plain text. Variables (`#recall:payload.order.id/fallback:#`) are filled in as text, line
 *    breaks stripped; a survey answer's bare-id token is left as written.
 *  - `from`: vestigial seed value, NOT the actual sender. Emails always send from the deployment
 *    `MAIL_FROM` (parity with Follow-ups); `from` is only used to derive the stable Message-ID domain.
 *
 * One deliberate divergence from that parity: `subject` and `body` are length-bounded here and
 * unbounded in Follow-ups. Nothing else caps them — the persisted schema is permissive so authors can
 * save work in progress — so without these the only ceiling is the 16MB proxy body cap, and every
 * consumer that walks the body (the blankness predicate, recall expansion, sanitization) inherits it.
 * The limits sit far above any body a person would write; Follow-ups is left alone because tightening
 * it would have to reckon with already-stored surveys.
 */
// Gmail clips a message past ~102KB, so a body larger than this cannot render intact anyway.
const MAX_BODY_LENGTH = 100_000;
// RFC 5322's maximum line length, and ~13x what a client will actually display.
export const WORKFLOW_EMAIL_MAX_SUBJECT_LENGTH = 998;
const MAX_SUBJECT_LENGTH = WORKFLOW_EMAIL_MAX_SUBJECT_LENGTH;

/**
 * A recipient read from a Variable when the step runs (ENG-7169), such as the customer's address in a
 * Webhook payload: `{type: "variable", ref: "payload.customer.email"}`. Whoever controls the Variable
 * chooses who gets the email, so a step with one must have a fixed subject and body (no Variables, no
 * attached response data, ADR 0082: the body may insert a Create invite step's link and nothing else):
 * the caller picks who gets it, not what it says. The resolved address is
 * not allowlist-checked; it is capped at 50 emails an hour per workflow on top of the organization's
 * caps, and an empty or invalid one fails the step.
 */
export const ZWorkflowVariableEmailRecipient = z
  .object({
    type: z.literal("variable"),
    ref: ZWorkflowDataRef.shape.path.describe(
      "Variable path holding the recipient's address, e.g. payload.customer.email."
    ),
  })
  .describe(
    "Recipient read from a Variable when the step runs. The step's subject and body must then be fixed: no Variables and no attached response data. The body may insert a Create invite step's link (steps.<stepId>.surveyInviteLink) and nothing else."
  );
export type TWorkflowVariableEmailRecipient = z.infer<typeof ZWorkflowVariableEmailRecipient>;

export const ZWorkflowEmailRecipient = z.union([
  z
    .string()
    .describe(
      "Either a literal email address, which must belong to someone who can access this workspace, or the element id of a survey question / hidden field holding the respondent's email (contact-info elements resolve index [2]). Enabling or testing a workflow whose literal recipient cannot access the workspace fails, and the runner will not send to one."
    ),
  ZWorkflowVariableEmailRecipient,
]);
export type TWorkflowEmailRecipient = z.infer<typeof ZWorkflowEmailRecipient>;

export const ZWorkflowSendEmailActionConfig = z
  .object({
    to: ZWorkflowEmailRecipient,
    from: z.email(),
    replyTo: z.array(z.email()),
    subject: z.string().max(MAX_SUBJECT_LENGTH),
    body: z
      .string()
      .max(MAX_BODY_LENGTH)
      .describe(
        'Email body as HTML. Only p, span, b, strong, i, em, a, br, ul, ol and li are sent; other tags and every style attribute are removed. A link (<a href="https://example.com">Read more</a>) is sent in the brand kit\'s Brand color. A link marked data-button (<a data-button href="https://example.com">Start the survey</a>) is sent as a button in Brand, its text in Brand text. A link or button may target a web address, a Create survey invite step\'s link (#recall:steps.<stepId>.surveyInviteLink/fallback:#) or, in a Response completed workflow, the response link (#recall:response.responseLink/fallback:#), each as the whole href; enabling refuses any other Variable in an href.'
      ),
    attachResponseData: z.boolean(),
    includeEmbeddedData: z
      .boolean()
      .optional()
      .describe(
        "Adds the response's Embedded Data to the attached response data. Replaces includeVariables."
      ),
    includeVariables: z.boolean().optional().meta({
      deprecated: true,
      description:
        "Deprecated: use includeEmbeddedData. Accepted until v7.0.0, never together with includeEmbeddedData.",
    }),
    includeHiddenFields: z.boolean().optional(),
    // ADR 0096: the step's brand kit. Optional so API and MCP writes may leave it out (the server stores
    // the Workspace default kit) and so a step a previous release saved still loads; a step without one
    // sends with the Workspace default kit.
    brandKitId: z
      .cuid2()
      .optional()
      .describe(
        "The brand kit the email is sent in. Left out on a write, the step keeps its kit, and a new step gets the workspace's default brand kit; it is always returned. Must be a kit available in the workflow's workspace (400 otherwise)."
      ),
  })
  .superRefine((config, ctx) => {
    // ADR 0050: an old and a new name are never mixed, so it is never unclear which one wins.
    if (config.includeEmbeddedData !== undefined && config.includeVariables !== undefined) {
      ctx.addIssue({
        code: "custom",
        message: "Use includeEmbeddedData or the deprecated includeVariables, not both",
        path: ["includeVariables"],
      });
    }
  });

/** Whether a step's response data includes Embedded Data, read from either name (ADR 0050). */
export const getIncludeEmbeddedData = (config: TWorkflowSendEmailActionConfig): boolean =>
  config.includeEmbeddedData ?? config.includeVariables ?? false;

export const isVariableEmailRecipient = (
  to: TWorkflowEmailRecipient
): to is TWorkflowVariableEmailRecipient => typeof to === "object";

export type TWorkflowSendEmailActionConfig = z.infer<typeof ZWorkflowSendEmailActionConfig>;

export const ZWorkflowSendEmailActionNode = ZWorkflowNodeBase.extend({
  type: z.literal("action"),
  actionType: z.literal(WORKFLOW_ACTIONS.SEND_EMAIL),
  config: ZWorkflowSendEmailActionConfig,
});

export type TWorkflowSendEmailActionNode = z.infer<typeof ZWorkflowSendEmailActionNode>;

/** Whether a node of any definition (draft or executable) is a Send email step. */
export const isSendEmailStep = <TNode extends { type: string }>(
  node: TNode
): node is Extract<TNode, { type: "action"; actionType: typeof WORKFLOW_ACTIONS.SEND_EMAIL }> =>
  node.type === "action" && "actionType" in node && node.actionType === WORKFLOW_ACTIONS.SEND_EMAIL;
