import { findWorkflowRecallTokens } from "../../variables/insert";
import { type TWorkflowExecutableCheckContext, checkTextVariables } from "../executable-checks";
import type { TWorkflowCreateInviteActionNode } from "./create-invite";
import { findWorkflowFixedEmailWithInviteLink, insertsOnlyWorkflowTriggerOwnVariables } from "./fixed-email";

const RECALL_TOKEN_START = "#recall:";
const countRecallTokens = (text: string): number => text.split(RECALL_TOKEN_START).length - 1;

/**
 * A text setting's Variables are ones this step can see. A bare question id (survey recall) is never
 * filled in on an invite, so it would go out as written: refused.
 */
const checkText = (
  text: string,
  context: TWorkflowExecutableCheckContext,
  path: (string | number)[]
): void => {
  checkTextVariables(text, context, path);
  if (countRecallTokens(text) > findWorkflowRecallTokens(text).length) {
    context.addIssue("Create invite settings may only insert Variables (payload., steps., response.)", path);
  }
};

/**
 * A link that goes into a fixed email takes the trigger's own Variables and fixed text in its link
 * parameters, and no step's output (ADR 0082): parameters are visible in the URL, so a value an HTTP
 * request fetched would be mailed to whoever the caller names. Embedded Data stays on the server and
 * may use any Variable.
 */
const checkFixedEmailLinkParameters = (
  node: TWorkflowCreateInviteActionNode,
  context: TWorkflowExecutableCheckContext
): void => {
  const email = findWorkflowFixedEmailWithInviteLink(context.steps.values(), node.id);
  if (!email) return;
  for (const [index, parameter] of node.config.linkParameters.entries()) {
    if (!insertsOnlyWorkflowTriggerOwnVariables(parameter.value)) {
      context.addIssue(
        `create_invite node ${node.id}'s link goes into the fixed email ${email.id}, whose recipient comes from a Variable, so its link parameters may use the trigger's own Variables and fixed text, and no step's output`,
        ["config", "linkParameters", index, "value"]
      );
    }
  }
};

/**
 * What a `create_invite` step needs to run, beyond the persisted schema: a survey, a value for a contact
 * it names, a Variable for an expiry read from one, and Variables this step can see. What depends on the
 * survey itself (a link survey, its fields and questions, the contacts licence, a date in the past) is
 * checked with the survey in hand (`checkCreateInviteStepSurvey`), on Enable and in the panel.
 */
export const checkCreateInvite = (
  node: TWorkflowCreateInviteActionNode,
  context: TWorkflowExecutableCheckContext
): void => {
  const { config } = node;
  if (config.surveyId === "") {
    context.addIssue(`create_invite node ${node.id} needs a survey`, ["config", "surveyId"]);
  }
  for (const [index, row] of config.embeddedData.entries()) {
    checkText(row.value, context, ["config", "embeddedData", index, "value"]);
  }
  if (config.contact) {
    if (config.contact.value.trim() === "") {
      context.addIssue(`create_invite node ${node.id} names a contact but no value to find it by`, [
        "config",
        "contact",
        "value",
      ]);
    }
    checkText(config.contact.value, context, ["config", "contact", "value"]);
  }
  checkText(config.externalReference, context, ["config", "externalReference"]);
  if (config.expiry.type === "fromVariable") {
    if (findWorkflowRecallTokens(config.expiry.value).length === 0) {
      context.addIssue(`create_invite node ${node.id} reads its expiry from a Variable but inserts none`, [
        "config",
        "expiry",
        "value",
      ]);
    }
    checkText(config.expiry.value, context, ["config", "expiry", "value"]);
  }
  for (const [index, parameter] of config.linkParameters.entries()) {
    checkText(parameter.value, context, ["config", "linkParameters", index, "value"]);
  }
  checkFixedEmailLinkParameters(node, context);
};
