import { type TWorkflowEmailRecipient, isVariableEmailRecipient } from "@formbricks/workflows";
import { getVariableDisplayName } from "@/modules/ee/workflows/lib/variable-name";
import type { TWorkflowVariableGroup } from "@/modules/ee/workflows/lib/variable-picker";

/**
 * The Send email recipient select (ENG-7182): survey fields and members as before, plus — for a
 * Webhook workflow — an address read from a Variable (`{type: "variable", ref}`, ENG-7169). A Select
 * holds strings, so a Variable recipient is the option value `variable:<path>`.
 */

const VARIABLE_PREFIX = "variable:";

export interface TRecipientVariableOption {
  value: string;
  label: string;
}

export const toRecipientSelectValue = (to: TWorkflowEmailRecipient): string =>
  isVariableEmailRecipient(to) ? `${VARIABLE_PREFIX}${to.ref}` : to;

export const fromRecipientSelectValue = (value: string): TWorkflowEmailRecipient =>
  value.startsWith(VARIABLE_PREFIX) ? { type: "variable", ref: value.slice(VARIABLE_PREFIX.length) } : value;

/**
 * Who a Send email step's Preview says the email goes to (ENG-7915): a literal address as it is, and a
 * survey field or a Variable as its name in brackets, the placeholder the body shows too, never an answer.
 */
export const getPreviewRecipient = (
  to: TWorkflowEmailRecipient,
  options: ReadonlyArray<{ type: string; id: string; label: string }>
): string => {
  if (isVariableEmailRecipient(to)) return `[${getVariableDisplayName(to.ref)}]`;
  const option = options.find((candidate) => candidate.id === to);
  // A team member's option is their address; every other option names a respondent's answer.
  const isAddress = !option || option.type === "user";
  return isAddress ? to : `[${option.label}]`;
};

/** Recipient Variables of one source (the payload, or one earlier step), headed as the @ picker heads it. */
export interface TRecipientVariableGroup {
  group: TWorkflowVariableGroup;
  options: TRecipientVariableOption[];
}

const toRecipientOption = (path: string, label: string): TRecipientVariableOption => ({
  value: `${VARIABLE_PREFIX}${path}`,
  label: `@${label}`,
});

/** The group a stored Variable path belongs to: the payload, or the step its `steps.<id>.` names. */
const isPathOfGroup = (group: TWorkflowVariableGroup, path: string): boolean =>
  group.kind === "step" ? path.startsWith(`steps.${group.stepId}.`) : path.startsWith(`${group.kind}.`);

/**
 * The Variables an address can come from: text Variables of the payload and of earlier steps, grouped by
 * where they come from. The current one stays listed in its group when the sample no longer has it, so
 * the field still shows what it sends to. One of a step that is gone has no group: the field then shows
 * it as unavailable.
 */
export const getRecipientVariableOptions = (
  groups: readonly TWorkflowVariableGroup[],
  current: TWorkflowEmailRecipient
): TRecipientVariableGroup[] => {
  const recipientGroups = groups
    .filter((group) => group.kind === "payload" || group.kind === "step")
    .map((group) => ({
      group,
      options: group.options
        .filter((option) => option.isPickable && option.typeHint === "text")
        .map((option) => toRecipientOption(option.path, option.label)),
    }))
    .filter(({ options }) => options.length > 0);

  if (!isVariableEmailRecipient(current)) return recipientGroups;
  const currentValue = toRecipientSelectValue(current);
  if (recipientGroups.some(({ options }) => options.some((option) => option.value === currentValue))) {
    return recipientGroups;
  }
  const orphan = toRecipientOption(current.ref, getVariableDisplayName(current.ref));
  if (recipientGroups.some(({ group }) => isPathOfGroup(group, current.ref))) {
    return recipientGroups.map((entry) =>
      isPathOfGroup(entry.group, current.ref) ? { ...entry, options: [...entry.options, orphan] } : entry
    );
  }
  const home: TWorkflowVariableGroup | undefined =
    groups.find((group) => isPathOfGroup(group, current.ref)) ??
    (current.ref.startsWith("payload.")
      ? { kind: "payload", hasSample: false, truncated: false, options: [] }
      : undefined);
  return home ? [...recipientGroups, { group: home, options: [orphan] }] : recipientGroups;
};
