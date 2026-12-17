"use client";

import { createContext, useContext } from "react";
import { TEditorIssue, getFieldIssue } from "@/modules/survey/editor/lib/validation-issues";

const NO_ISSUES: TEditorIssue[] = [];

const EditorIssuesContext = createContext<TEditorIssue[]>(NO_ISSUES);

/**
 * The editor's current issues, for any field to read without every question form passing them down.
 * Outside the editor there are none.
 */
export const EditorIssuesProvider = EditorIssuesContext.Provider;

export const useEditorIssues = (): TEditorIssue[] => useContext(EditorIssuesContext);

const EditorValidationPassContext = createContext(0);

/**
 * A count the editor bumps for every refused save or publish (and every blocked-button click that lists
 * errors), so a card can tell a new attempt from the same problem still standing. Outside the editor it is 0.
 */
export const EditorValidationPassProvider = EditorValidationPassContext.Provider;

export const useEditorValidationPass = (): number => useContext(EditorValidationPassContext);

/** The issue on one field of one card, if there is one. */
export const useFieldIssue = (
  targetId: string | undefined,
  field: string | null
): TEditorIssue | undefined => {
  const issues = useEditorIssues();
  return targetId ? getFieldIssue(issues, targetId, field) : undefined;
};
