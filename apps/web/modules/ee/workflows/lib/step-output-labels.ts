import type { TFunction } from "i18next";
import {
  type TWorkflowCreateInviteOutput,
  type TWorkflowNode,
  WORKFLOW_CREATE_INVITE_OUTPUTS,
} from "@formbricks/workflows";

/**
 * A Create invite output's name as every surface shows it: the @ picker, a Variable's chip in a field
 * and on the canvas, and the step panel's Variables card (Survey invite link, Survey invite ID, Formbricks contact ID, Contact email, Is contact found,
 * Is new invite).
 * A switch of literal keys, so the translation scan sees each one.
 */
export const getCreateInviteOutputLabel = (output: TWorkflowCreateInviteOutput, t: TFunction): string => {
  switch (output) {
    case "surveyInviteLink":
      return t("workspace.workflows.create_invite_output_link");
    case "surveyInviteId":
      return t("workspace.workflows.create_invite_output_invite_id");
    case "contactId":
      return t("workspace.workflows.create_invite_output_contact_id");
    case "contactEmail":
      return t("workspace.workflows.create_invite_output_contact_email");
    case "isContactFound":
      return t("workspace.workflows.create_invite_output_contact_found");
    case "isNewInvite":
      return t("workspace.workflows.create_invite_output_created");
  }
  throw new Error("Unhandled create invite output", { cause: output satisfies never });
};

const isCreateInviteOutput = (field: string): field is TWorkflowCreateInviteOutput =>
  (WORKFLOW_CREATE_INVITE_OUTPUTS as readonly string[]).includes(field);

/**
 * The name of a step output's field, the part of `steps.<id>.<field>` after the step's id: a Create
 * invite output by its translated name, any other (an HTTP request's `status`, `body.json.club`) by
 * its path, as the picker lists it.
 */
export const getStepOutputFieldLabel = (
  node: TWorkflowNode | undefined,
  field: string,
  t: TFunction
): string =>
  node?.type === "action" && node.actionType === "create_invite" && isCreateInviteOutput(field)
    ? getCreateInviteOutputLabel(field, t)
    : field;

/** A step output's chip: its field and the step's name, `Created · Order invite`, as the picker's chip. */
export const formatStepOutputChipLabel = (fieldLabel: string, stepName: string): string =>
  `${fieldLabel} · ${stepName}`;
