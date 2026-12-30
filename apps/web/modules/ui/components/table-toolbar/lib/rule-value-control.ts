import { isMultiValuePick, operatorTakesValue, operatorTakesValues } from "./operators";
import type { TFilterProperty, TRuleOperator } from "./types";

/** The rule operators that match one exact value, so a listed value is the one worth picking. */
const EXACT_OPERATORS: ReadonlySet<TRuleOperator> = new Set(["equals", "notEquals"]);

/**
 * What an Advanced filter rule's value slot shows, from its property and operator:
 *
 * - `placeholder`: no property or operator yet, so the slot holds its place, disabled.
 * - `none`: the operator compares against nothing (is set, is not set).
 * - `editor`: the conditions editor's own combobox: a list operator's multi-pick over fixed options.
 * - `picker`: one value picked from the property's fixed or looked-up values; an enum's always are. A
 *   `suggestOnTextRules` text property picks on its partial-match rules too, where typed text still counts.
 * - `multiPicker`: several values picked from the property's fixed or looked-up values: `equals` /
 *   `notEquals` with `multiValueEquals`, `contains` / `doesNotContain` with `multiValueContains`, and any
 *   list operator on looked-up values, which the editor's combobox cannot list.
 * - `date`, `number`, `text`: a value typed, or a day picked.
 */
export type TRuleValueControl =
  | "placeholder"
  | "none"
  | "editor"
  | "picker"
  | "multiPicker"
  | "date"
  | "number"
  | "text";

/**
 * Whether a typed value should lead the picker's list: on a partial-match rule ("contains" and the like)
 * the text typed is the value, and a listed value is only a suggestion. On an exact rule the closest
 * listed value leads, because typed text that matches nothing matches no rows.
 */
export const typedValueLeads = (operator: TRuleOperator | ""): boolean =>
  operator !== "" && !EXACT_OPERATORS.has(operator);

export const getRuleValueControl = (
  property: TFilterProperty | undefined,
  operator: TRuleOperator | ""
): TRuleValueControl => {
  if (!property || !operator) return "placeholder";
  if (!operatorTakesValue(operator)) return "none";
  if (operatorTakesValues(operator, property)) {
    return isMultiValuePick(operator, property) || property.loadOptions ? "multiPicker" : "editor";
  }
  if (property.valueType === "date") return "date";

  const hasFixedValues = Boolean(property.options?.length) && !property.loadOptions;
  const hasValues = Boolean(property.options?.length) || Boolean(property.loadOptions);
  // A listed value is what an exact match wants; "contains" and the like want typed text, unless the
  // property's few fixed values are all there is to compare against.
  if (hasValues && EXACT_OPERATORS.has(operator)) return "picker";
  if (property.valueType === "enum" && hasFixedValues) return "picker";
  if (property.valueType === "string" && property.loadOptions && property.suggestOnTextRules) return "picker";
  if (property.valueType === "number") return "number";
  return "text";
};
