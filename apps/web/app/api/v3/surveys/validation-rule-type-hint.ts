import { APPLICABLE_RULES, ZValidationRuleType } from "@formbricks/types/surveys/validation-rules";
import { isPlainObject } from "./guards";

const KNOWN_VALIDATION_RULE_TYPES = new Set<string>(ZValidationRuleType.options);

/** Characters of an unknown rule `type` echoed back in its error. */
const ECHOED_RULE_TYPE_MAX = 64;

/**
 * The reason for a validation rule whose type no element knows, naming the rules this element type takes
 * (ENG-7264), so an agent that guessed `maxRanks` learns `maxRanked` instead of reading the whole enum.
 * Undefined for a known type, which is left to the schema.
 */
export function unknownValidationRuleTypeReason(rule: unknown, elementType: unknown): string | undefined {
  if (!isPlainObject(rule) || typeof rule.type !== "string" || KNOWN_VALIDATION_RULE_TYPES.has(rule.type)) {
    return undefined;
  }
  // The echo is cut: the type is caller text, and the reason only needs enough of it to be recognised.
  const ruleType =
    rule.type.length > ECHOED_RULE_TYPE_MAX ? `${rule.type.slice(0, ECHOED_RULE_TYPE_MAX)}…` : rule.type;
  const applicable =
    typeof elementType === "string" && Object.hasOwn(APPLICABLE_RULES, elementType)
      ? APPLICABLE_RULES[elementType]
      : undefined;
  const lead = `Unknown validation rule type '${ruleType}'.`;
  if (!applicable) return `${lead} Rule types: ${ZValidationRuleType.options.join(", ")}`;
  if (applicable.length === 0) return `${lead} A ${String(elementType)} element takes no validation rules`;
  return `${lead} A ${String(elementType)} element takes: ${applicable.join(", ")}`;
}
