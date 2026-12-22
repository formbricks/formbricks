import { TSurveyEditorTabs } from "@formbricks/types/surveys/types";

// The tabs an issue can live on.
export type TIssueTab = TSurveyEditorTabs;

/**
 * One thing that stops a survey from being published, with where it is and what to do about it.
 *
 * `level` follows the design: a "field" issue belongs to one input (message above the input, red border),
 * a "question" issue to a whole card or a group inside it (message at the top of the card, red bar).
 */
export interface TEditorIssue {
  key: string;
  tab: TIssueTab;
  /** DOM id of the card or row the issue lives on: element id, block id, "start", an ending id or a rule id. */
  targetId: string | null;
  level: "field" | "question";
  /** The input inside the card, e.g. "headline" or "choices.2.label"; null when the whole card is meant. */
  field: string | null;
  /** Short, fix-first text, shown next to the field. */
  message: string;
  /** Where the issue is, for the summary, e.g. "Block 1, Question 2". Null when the message says it itself. */
  location: string | null;
  /** Set on the per-language "missing translations" entries, which point at the Language tab. */
  languageCode?: string;
}

// Fields ElementFormInput renders itself, so the issue can sit next to the input. Anything else is
// listed at the top of its card instead.
export const INLINE_FIELD_PATTERN =
  /^(headline|subheader|html|placeholder|upperLabel|lowerLabel|label|imageAltText|buttonLabel|backButtonLabel|ctaButtonLabel|otherOptionPlaceholder|(choices|rows|columns|fields)\.\d+\.label)$/;

/** A form field's placeholder; its label is one of the listed fields above. */
const FORM_FIELD_PLACEHOLDER_PATTERN = /^fields\.\d+\.placeholder$/;

export const isInlineIssueField = (field: string | null): boolean =>
  field !== null && (INLINE_FIELD_PATTERN.test(field) || FORM_FIELD_PLACEHOLDER_PATTERN.test(field));

/**
 * The issue field an ElementFormInput `id` stands for: `choice-2` is the schema's `choices.2.label`, and
 * `field-2-placeholder` its `fields.2.placeholder`.
 */
export const toIssueFieldKey = (inputId: string): string => {
  const formField = /^field-(\d+)-(label|placeholder)$/.exec(inputId);
  if (formField) return `fields.${formField[1]}.${formField[2]}`;
  const match = /^(choice|row|column)-(\d+)$/.exec(inputId);
  if (!match) return inputId;
  return `${match[1]}s.${match[2]}.label`;
};

const makeKey = (issue: Omit<TEditorIssue, "key">): string =>
  [issue.tab, issue.targetId, issue.field, issue.languageCode, issue.message].join("|");

export const withKey = (issue: Omit<TEditorIssue, "key">): TEditorIssue => ({
  ...issue,
  key: makeKey(issue),
});

/** The value of the `data-issue-field` attribute that marks a field's input, so a summary link can find it. */
export const getIssueFieldKey = (targetId: string, field: string): string => `${targetId}:${field}`;
