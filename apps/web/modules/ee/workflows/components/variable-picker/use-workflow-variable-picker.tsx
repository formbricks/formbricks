"use client";

import { useAtomValue, useSetAtom } from "jotai";
import { type ReactNode, useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { WorkflowVariablePicker } from "@/modules/ee/workflows/components/variable-picker/workflow-variable-picker";
import { useWorkflowVariableGroups } from "@/modules/ee/workflows/hooks/use-workflow-variable-groups";
import type { TJsonEditorVariable } from "@/modules/ee/workflows/lib/json-editor";
import {
  type TWorkflowStepVariableContext,
  type TWorkflowVariableGroup,
  getInviteLinkVariableGroups,
  getTriggerOwnVariableGroups,
  getWorkflowVariableChipLabel,
  getWorkflowVariableLabel,
  getWorkflowVariableRecallItems,
} from "@/modules/ee/workflows/lib/variable-picker";
import { openWorkflowNodeConfigModalAtom, workflowDefinitionAtom } from "@/modules/ee/workflows/state/editor";
import type { TEditorRecallSource } from "@/modules/ui/components/editor/components/recall-source";

/**
 * A field's ask for a Variable. The same shape as the JsonEditor's `onRequestVariable` request, so
 * `onRequestVariable={picker.requestVariable}` works as is.
 */
export interface TWorkflowVariableRequest {
  /** Viewport position to open at; null opens at the top left of the viewport. */
  anchorRect: { left: number; top: number; bottom: number } | null;
  /** Writes the picked Variable into the field (as a `#recall:<path>/fallback:#` token, or otherwise). */
  insert: (variable: TJsonEditorVariable) => void;
  /** Closed without a pick. */
  dismiss: () => void;
}

export interface TWorkflowVariablePicker {
  /** Every Variable the step can use, whatever the picker offers (`restrictTo`). */
  groups: TWorkflowVariableGroup[];
  /** Opens the picker for a field; the field's `insert` or `dismiss` is called once when it closes. */
  requestVariable: (request: TWorkflowVariableRequest) => void;
  /** Render this once next to the fields that call `requestVariable`. */
  pickerElement: ReactNode;
  /** For the kit `Editor`'s and `RecallInput`'s `recallSource`: Variable chips and this picker on `@`. */
  recallSource: TEditorRecallSource;
}

/**
 * The Variable picker (ENG-7113) for the fields of one step: the groups that step can use and two
 * ways to plug them into a field — `requestVariable` for the JsonEditor, and `recallSource` for the
 * kit Editor (an email body) and one-line fields (`WorkflowVariableInput`).
 */
export const useWorkflowVariablePicker = ({
  nodeId,
  stepContext,
  restrictTo,
}: {
  nodeId: string;
  stepContext?: TWorkflowStepVariableContext;
  /**
   * What the picker offers, and says why (ADR 0082): `inviteLinks`, Create invite links and nothing
   * else, for a fixed email's body (its recipient comes from a Variable); `triggerOwn`, the trigger's
   * own Variables and no step's output, for the link parameters of an invite such an email sends.
   */
  restrictTo?: "inviteLinks" | "triggerOwn";
}): TWorkflowVariablePicker => {
  const { t } = useTranslation();
  const groups = useWorkflowVariableGroups(nodeId, stepContext);
  const pickerGroups = useMemo(() => {
    if (restrictTo === "inviteLinks") return getInviteLinkVariableGroups(groups);
    if (restrictTo === "triggerOwn") return getTriggerOwnVariableGroups(groups);
    return groups;
  }, [groups, restrictTo]);
  let note: string | undefined;
  if (restrictTo === "inviteLinks") note = t("workspace.workflows.variable_picker_invite_links_only");
  else if (restrictTo === "triggerOwn") note = t("workspace.workflows.variable_picker_trigger_own_only");
  const triggerId = useAtomValue(workflowDefinitionAtom)?.trigger?.id ?? null;
  const openNodeConfigModal = useSetAtom(openWorkflowNodeConfigModalAtom);
  const [request, setRequest] = useState<TWorkflowVariableRequest | null>(null);

  const openTrigger = useMemo(
    () => (triggerId ? () => openNodeConfigModal(triggerId) : undefined),
    [triggerId, openNodeConfigModal]
  );

  const requestVariable = useCallback((next: TWorkflowVariableRequest) => setRequest(next), []);

  const pickerElement = request ? (
    <WorkflowVariablePicker
      groups={pickerGroups}
      note={note}
      anchorRect={request.anchorRect ?? { left: 0, top: 0, bottom: 0 }}
      onSelect={(option) => {
        setRequest(null);
        request.insert({ path: option.path });
      }}
      onClose={() => {
        setRequest(null);
        request.dismiss();
      }}
      onOpenTrigger={
        openTrigger &&
        (() => {
          setRequest(null);
          request.dismiss();
          openTrigger();
        })
      }
    />
  ) : null;

  const recallSource = useMemo<TEditorRecallSource>(
    () => ({
      getRecallItems: (text) => getWorkflowVariableRecallItems(text, groups),
      getRecallItemLabel: (id) => getWorkflowVariableLabel(groups, id),
      // A run fills in nothing for a missing value, so a Variable needs no fallback.
      isFallbackOptional: true,
      renderPicker: ({ recallItems, addRecallItem, setShowRecallItemSelect }) => (
        <WorkflowVariablePicker
          groups={pickerGroups}
          note={note}
          excludedPaths={recallItems.map((item) => item.id)}
          onSelect={(option) =>
            addRecallItem({ id: option.path, label: getWorkflowVariableChipLabel(option), type: "variable" })
          }
          onClose={() => setShowRecallItemSelect(false)}
          onOpenTrigger={
            openTrigger &&
            (() => {
              setShowRecallItemSelect(false);
              openTrigger();
            })
          }
        />
      ),
    }),
    [groups, pickerGroups, note, openTrigger]
  );

  return { groups, requestVariable, pickerElement, recallSource };
};
