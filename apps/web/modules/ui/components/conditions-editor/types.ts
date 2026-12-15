import type { ReactNode } from "react";
import type { FieldErrors } from "react-hook-form";
import type { TSurveyQuotaInput } from "@formbricks/types/quota";
import { TConnector } from "@formbricks/types/surveys/logic";
import { TComboboxGroupedOption, TComboboxOption } from "@/modules/ui/components/input-combo-box";
import type { TConditionsEditorLead, TSentenceLeadAlign } from "./lib/sentence";

export interface TGenericCondition {
  id: string;
  leftOperand: {
    value: string;
    type: string;
    meta?: Record<string, unknown>;
  };
  operator: string;
  rightOperand?: {
    value: string | number | string[];
    type: string;
  };
}

export interface TGenericConditionGroup<T extends TGenericCondition = TGenericCondition> {
  id: string;
  connector: TConnector;
  conditions: (T | TGenericConditionGroup<T>)[];
}

export interface TConditionValueProps {
  show?: boolean;
  options: TComboboxGroupedOption[];
  showInput?: boolean;
  inputType?: string;
}

export interface TConditionsEditorCallbacks<T extends TGenericCondition = TGenericCondition> {
  onAddConditionBelow: (resourceId: string) => void;
  onRemoveCondition: (resourceId: string) => void;
  onDuplicateCondition: (resourceId: string) => void;
  onCreateGroup?: (resourceId: string) => void;
  onUpdateCondition: (resourceId: string, updates: Partial<T>) => void;
  onToggleGroupConnector: (groupId: string) => void;
}

export interface TConditionsEditorConfig<T extends TGenericCondition = TGenericCondition> {
  getLeftOperandOptions: () => TComboboxGroupedOption[];
  getOperatorOptions: (condition: T) => TComboboxOption[];
  getValueProps: (condition: T) => TConditionValueProps;
  getDefaultOperator: () => string;
  formatLeftOperandValue: (condition: T) => string;
  /**
   * The right operand as the value picker shows it, when it isn't the stored value as it is: a matrix
   * row condition reads its column ids back to the positions its options use (ENG-6934). Omitted means
   * the stored value.
   */
  formatRightOperandValue?: (condition: T) => string | number | string[] | undefined;
  /**
   * Renders the right-operand control for a condition when the default combobox does not fit —
   * a date picker, or a pick-list fetched per data source. Return `undefined` to fall back to the
   * combobox described by `getValueProps`, `null` to render nothing (a valueless operator).
   */
  renderValueInput?: (condition: T) => ReactNode | undefined;
  /**
   * Whether a condition at this nesting depth (0 = the top level) may be wrapped in a new group.
   * Omitted means always, as long as `onCreateGroup` is given; a caller with a depth limit says no here.
   */
  canCreateGroup?: (depth: number) => boolean;
  /**
   * Shown in the first operand and the operator while they are empty, and in the first operand's
   * search. Omitted: the survey wording ("Choose a question or field", "Condition", "Search questions
   * and fields"); a caller whose fields are not questions names its own.
   */
  leftOperandPlaceholder?: string;
  operatorPlaceholder?: string;
  leftOperandSearchPlaceholder?: string;
  /**
   * Drops the row menu (add below, remove, duplicate, group): for an editor that holds exactly one
   * condition standing for something removed elsewhere, such as a dashboard filter's chip.
   */
  hideConditionMenu?: boolean;
}

/** The props of the conditions editor. */
export interface ConditionsEditorProps {
  conditions: TGenericConditionGroup;
  config: TConditionsEditorConfig;
  callbacks: TConditionsEditorCallbacks;
  depth?: number;
  quotaErrors?: FieldErrors<TSurveyQuotaInput>;
  isSubmitted?: boolean;
  /** Hides the all/any picker: every condition combines with the group's fixed connector. */
  isConnectorLocked?: boolean;
  /** Where "If" and the connectors sit in their column (default `end`). */
  leadAlign?: TSentenceLeadAlign;
  /**
   * The word before the first condition: "If" for a rule (the default: logic, show-if, quotas, show
   * conditions, workflow If/else), "Where" for a filter that finds rows (the table Advanced filter,
   * chart filters).
   */
  lead?: TConditionsEditorLead;
}
