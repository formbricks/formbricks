import type {
  TWorkflowCreateInviteActionConfig,
  TWorkflowCreateInviteActionNode,
} from "@formbricks/workflows";
import type { TEditorRecallSource } from "@/modules/ui/components/editor/components/recall-source";

/** What every card of the Create invite panel gets from the panel. */
export interface TCreateInviteCardProps {
  node: TWorkflowCreateInviteActionNode;
  isEditable: boolean;
  updateConfig: (next: Partial<TWorkflowCreateInviteActionConfig>) => void;
  /** The step's Variable picker, opened with `@` in the card's fields. */
  recallSource: TEditorRecallSource;
  /** The message of what Enable would refuse at a setting's path, or null. */
  problemText: (configPath: string) => string | null;
}
