"use client";

import type { useStore } from "jotai";
import type { TWorkflowDefinition } from "@formbricks/workflows";
import { workflowUndoAtom } from "@/modules/ee/workflows/state/editor";
import { actionToast } from "@/modules/ui/components/action-toast";

interface TUndoToastInput {
  message: string;
  undoLabel: string;
  /** The definition before the edit: Undo only acts while that edit is still the last one. */
  previous: TWorkflowDefinition;
  store: ReturnType<typeof useStore>;
}

/**
 * Says an edit happened ("Moved “…”.", "Deleted “…”.") with an Undo that undoes it through the editor's
 * history, so Redo can bring it back. After another edit, Undo is the toolbar's and the button does nothing.
 */
export const showUndoToast = ({ message, undoLabel, previous, store }: TUndoToastInput) =>
  actionToast.success(message, {
    duration: 6000,
    action: {
      label: undoLabel,
      onClick: () => {
        const history = store.get(workflowUndoAtom);
        if (history?.undoesTo(previous)) history.undo();
      },
    },
  });
