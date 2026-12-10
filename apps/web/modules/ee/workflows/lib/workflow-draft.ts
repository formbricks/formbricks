import {
  type TWorkflowDefinition,
  type TWorkflowStatus,
  ZWorkflowDefinitionInput,
} from "@formbricks/workflows";

type TSendableWorkflowDefinition = ReturnType<typeof ZWorkflowDefinitionInput.parse>;

/** Why a draft can't be sent at all. Distinct from a save the API refused: nothing is attempted. */
export type TInvalidWorkflowDraft = { code: "name_required" | "definition"; detail?: string };

/**
 * Whether a workflow's name is missing (blank once trimmed). The one rule for the save, the save pill and the
 * editor's live validation.
 */
export const isWorkflowNameMissing = (workflowName: string): boolean => workflowName.trim().length === 0;

/** Whether two reasons a draft can't be sent say the same thing, so the save pill keeps the one it shows. */
export const isSameInvalidWorkflowDraft = (
  a: TInvalidWorkflowDraft | null,
  b: TInvalidWorkflowDraft | null
): boolean => a === b || (a !== null && b !== null && a.code === b.code && a.detail === b.detail);

/**
 * The definition half of {@link checkWorkflowDraft}: whether autosave can send a workflow's definition, and
 * the parsed definition it sends. The definition is only sent while the workflow isn't enabled: the API
 * refuses one on an enabled workflow, so an enabled workflow's definition is never checked here.
 */
export const checkWorkflowDraftDefinition = (draft: {
  definition: TWorkflowDefinition;
  status: TWorkflowStatus;
}): { invalid: TInvalidWorkflowDraft } | { definition: TSendableWorkflowDefinition | undefined } => {
  if (draft.status === "enabled") return { definition: undefined };
  const parsed = ZWorkflowDefinitionInput.safeParse(draft.definition);
  if (!parsed.success) return { invalid: { code: "definition", detail: parsed.error.issues[0]?.message } };
  return { definition: parsed.data };
};

/**
 * Whether autosave can send a draft, and the definition it sends. One rule for the save (which sends
 * `definition`) and the save pill (which says "Not saved" instead of "Saving…" while a draft can't be
 * sent): a name ({@link isWorkflowNameMissing}), then the definition ({@link checkWorkflowDraftDefinition}).
 */
export const checkWorkflowDraft = (draft: {
  workflowName: string;
  definition: TWorkflowDefinition;
  status: TWorkflowStatus;
}): { invalid: TInvalidWorkflowDraft } | { definition: TSendableWorkflowDefinition | undefined } => {
  if (isWorkflowNameMissing(draft.workflowName)) return { invalid: { code: "name_required" } };
  return checkWorkflowDraftDefinition(draft);
};
