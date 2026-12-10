import { type TWorkflowDefinition, ZWorkflowDefinitionInput } from "@formbricks/workflows";

type TSendableWorkflowDefinition = ReturnType<typeof ZWorkflowDefinitionInput.parse>;

/** Why a draft can't be sent at all. Distinct from a save the API refused: nothing is attempted. */
export type TInvalidWorkflowDraft = { code: "name_required" | "definition"; detail?: string };

/**
 * Whether autosave can send a draft, and the definition it sends. One rule for the save (which sends
 * `definition`) and the save pill (which says "Not saved" instead of "Saving…" while a draft can't be
 * sent). The definition is only sent while the workflow isn't enabled (`includeDefinition`): the API
 * refuses one on an enabled workflow, so an enabled workflow's draft is never checked here.
 */
export const checkWorkflowDraft = (draft: {
  workflowName: string;
  definition: TWorkflowDefinition;
  includeDefinition: boolean;
}): { invalid: TInvalidWorkflowDraft } | { definition: TSendableWorkflowDefinition | undefined } => {
  if (!draft.workflowName.trim()) return { invalid: { code: "name_required" } };
  if (!draft.includeDefinition) return { definition: undefined };
  const parsed = ZWorkflowDefinitionInput.safeParse(draft.definition);
  if (!parsed.success) return { invalid: { code: "definition", detail: parsed.error.issues[0]?.message } };
  return { definition: parsed.data };
};
