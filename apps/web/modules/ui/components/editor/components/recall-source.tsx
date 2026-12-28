"use client";

import type { TFunction } from "i18next";
import type { ReactNode } from "react";
import type { TSurvey, TSurveyRecallItem } from "@formbricks/types/surveys/types";
import { getRecallItemLabel, getRecallItems } from "@/lib/utils/recall";
import { createReservedFieldLabeler } from "@/modules/embedded-data/lib/field-display";
import { RecallItemSelect } from "@/modules/survey/components/element-form-input/components/recall-item-select";

export interface TEditorRecallPickerProps {
  /** Items already in the text, which a picker may leave out. */
  recallItems: TSurveyRecallItem[];
  addRecallItem: (item: TSurveyRecallItem) => void;
  setShowRecallItemSelect: (show: boolean) => void;
}

/**
 * Where the editor's `@` recall gets its items: what a token in the text is called, and the menu
 * that inserts a new one. A survey field uses `createSurveyRecallSource`; a workflow step brings its
 * Variable picker (ENG-7113).
 */
export interface TEditorRecallSource {
  /** Recall items for the complete tokens in `text`. A token without an item is dropped from the text. */
  getRecallItems: (text: string) => TSurveyRecallItem[];
  /** The current label of a token's id, so a chip follows a rename; undefined keeps its label. */
  getRecallItemLabel: (id: string) => string | undefined;
  renderPicker: (props: TEditorRecallPickerProps) => ReactNode;
  /**
   * Whether `@` may open the menu after `textBefore` (the field's text up to the `@`, tokens
   * included). Left out, it always may; a workflow URL field allows it only in the path (ADR 0053).
   */
  canInsertAt?: (textBefore: string) => boolean;
  /**
   * Whether a chip may stay without a fallback. A workflow Variable may: a run fills in nothing. Left
   * out, a fallback is required, as survey recall needs one.
   */
  isFallbackOptional?: boolean;
}

/**
 * Rows a caller adds to the survey recall picker, under their own headings after the survey's groups:
 * a workflow email's earlier steps, whose outputs the survey knows nothing of.
 */
export interface TRecallExtraGroup {
  label: string;
  options: TSurveyRecallItem[];
}

/**
 * The survey recall the editor has always had: questions, Embedded Data and auto-captured fields, plus
 * any `extraGroups` the caller adds.
 */
export const createSurveyRecallSource = (
  localSurvey: TSurvey,
  elementId: string,
  selectedLanguageCode: string,
  t: TFunction,
  extraGroups?: readonly TRecallExtraGroup[]
): TEditorRecallSource => ({
  getRecallItems: (text) =>
    getRecallItems(text, localSurvey, selectedLanguageCode, createReservedFieldLabeler(t)),
  getRecallItemLabel: (id) =>
    getRecallItemLabel(id, localSurvey, selectedLanguageCode, createReservedFieldLabeler(t)),
  renderPicker: ({ recallItems, addRecallItem, setShowRecallItemSelect }) => (
    <RecallItemSelect
      localSurvey={localSurvey}
      elementId={elementId}
      addRecallItem={addRecallItem}
      setShowRecallItemSelect={setShowRecallItemSelect}
      recallItems={recallItems}
      selectedLanguageCode={selectedLanguageCode}
      extraGroups={extraGroups}
    />
  ),
});
