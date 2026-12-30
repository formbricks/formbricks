import { TFunction } from "i18next";
import { getLanguageLabel } from "@formbricks/i18n-utils/utils";
import {
  TSurvey,
  type TSurveyRefinementOptions,
  ZSurveyWithEditedSegment,
  getZSurveyWithEditedSegment,
} from "@formbricks/types/surveys/types";
import { withPageDates } from "@/modules/survey/editor/lib/survey-dates";
import { toTranslationTexts } from "@/modules/survey/multi-language-surveys/lib/translation-texts";
import { extractTranslatableStrings } from "@/modules/survey/multi-language-surveys/lib/utils";
import { getMissingTexts } from "@/modules/translations/lib/translation-texts";
import { describeCodeIssueAtPath } from "./code-messages";
import { isConditionalLogicMessage, toFlowTabMessage, withoutFlowPrefix } from "./flow-error-message";
import { getLogicDestinationErrorMessage } from "./logic-destination-error";
import { TDescribableIssue } from "./validation";
import {
  COLLECTION_FIELDS,
  TPath,
  getFieldIssueMessage,
  getInvalidLanguageCodes,
  splitFieldPath,
  toSchemaFieldKey,
  withDuplicateLabelsMessage,
} from "./validation-issue-messages";
import { TEditorIssue, TIssueTab, withKey } from "./validation-issue-types";

// The schema names a welcome or ending card's fields differently from the inputs that edit them.
const CARD_FIELD_TO_INPUT: Record<string, string> = {
  cardHeadline: "headline",
  welcomeCardSubheader: "subheader",
  welcomeCardHtml: "subheader",
  endingCardButtonLabel: "buttonLabel",
};

const mapCardIssue = (
  issue: TDescribableIssue,
  targetId: string | null,
  fieldPath: TPath,
  location: string,
  t: TFunction
): TEditorIssue => {
  const schemaField = splitFieldPath(fieldPath).field;
  const field = schemaField ? (CARD_FIELD_TO_INPUT[schemaField] ?? schemaField) : null;
  return withKey({
    tab: "elements",
    targetId,
    level: field && !COLLECTION_FIELDS.has(field) ? "field" : "question",
    field,
    message: getFieldIssueMessage(issue, field, { isCard: true }, t),
    location,
  });
};

/**
 * A rule whose jump has no usable destination is reported by the schema up to three times ("cannot be empty",
 * "is not a valid block id", "no longer exists"). It is one thing to fix, so all three say the same, and the
 * duplicates fall away on their identical key.
 */
const DESTINATION_ISSUE_PATTERN =
  /target block id (cannot be empty|is not a valid block id)|jump destination in .* no longer exists/i;

const getDestinationMessage = (
  issue: TDescribableIssue,
  survey: TSurvey,
  ruleIds: string[],
  t: TFunction
): string | null => {
  const missing = getLogicDestinationErrorMessage(issue as never, survey.blocks, t);
  const isDestinationIssue = missing !== null || DESTINATION_ISSUE_PATTERN.test(issue.message);
  if (!isDestinationIssue) return null;

  // A destination that was never picked is "choose one"; one that was deleted says which block lost it.
  const blocks = survey.blocks;
  const rules = [...(survey.startLogic ?? []), ...blocks.flatMap((block) => block.logic ?? [])];
  const hasEmptyJump = rules
    .filter((rule) => ruleIds.includes(rule.id))
    .some((rule) =>
      rule.actions.some((action) => action.objective === "jumpToBlock" && action.target.trim() === "")
    );
  return hasEmptyJump || missing === null
    ? t("workspace.surveys.edit.issue_rule_choose_destination")
    : missing;
};

const mapRuleIssue = (
  issue: TDescribableIssue,
  survey: TSurvey,
  ruleIds: string[],
  t: TFunction
): TEditorIssue[] => {
  const message =
    getDestinationMessage(issue, survey, ruleIds, t) ??
    getConditionMessage(issue.message, t) ??
    toFlowTabMessage(issue.message, t("workspace.surveys.edit.flow.tab"));

  const targets = ruleIds.length ? ruleIds : [null];
  return targets.map((targetId) =>
    withKey({ tab: "flow", targetId, level: "field", field: null, message, location: null })
  );
};

const getShowIfItemLabel = (collection: string, n: number, t: TFunction): string => {
  if (collection === "rows") return t("common.row_n", { n });
  if (collection === "columns") return t("common.column_n", { n });
  return t("common.choice_n", { n });
};

/** A condition the schema rejects, in the author's words: the schema talks about "operands" and "operators". */
const getConditionMessage = (schemaMessage: string, t: TFunction): string | null => {
  // An operator that takes no value was given one: asking for a value would say the opposite of what to fix.
  if (/should not be (present|defined)/i.test(schemaMessage)) return null;
  if (/left operand|(element|question) id cannot be empty/i.test(schemaMessage))
    return t("workspace.surveys.edit.issue_show_if_question");
  if (/right operand/i.test(schemaMessage)) return t("workspace.surveys.edit.issue_show_if_value");
  return null;
};

const getShowIfMessage = (schemaMessage: string, t: TFunction): string =>
  getConditionMessage(schemaMessage, t) ?? withoutFlowPrefix(schemaMessage);

/**
 * A show-if that does not hold together: the condition of a block, a question or one of its options. These
 * are written on the Flow tab, so that is where they are listed, though the schema reports them under the
 * question's path.
 */
const mapShowIfIssue = (
  issue: TDescribableIssue,
  survey: TSurvey,
  path: TPath,
  t: TFunction
): TEditorIssue => {
  const blockIndex = typeof path[1] === "number" ? path[1] : -1;
  const block = survey.blocks[blockIndex];
  const elementIndex = path[2] === "elements" && typeof path[3] === "number" ? path[3] : null;
  const element = elementIndex === null ? undefined : block?.elements[elementIndex];

  // Whose show-if it is: the block's or the question's own (`showIf`), or one of the question's options.
  const showIfIndex = path.indexOf("showIf");
  const ownerPath = path.slice(
    elementIndex === null ? 2 : 4,
    showIfIndex === -1 ? undefined : showIfIndex + 1
  );
  const field = ownerPath.length > 0 ? ownerPath.join(".") : "showIf";
  const item = /^(choices|rows|columns)\.(\d+)\.showIf$/.exec(field);
  const message = getShowIfMessage(issue.message, t);

  return withKey({
    tab: "flow",
    targetId: element?.id ?? block?.id ?? null,
    level: "field",
    field,
    message: item
      ? t("workspace.surveys.edit.issue_item_show_if", {
          item: getShowIfItemLabel(item[1], Number(item[2]) + 1, t),
          message,
        })
      : t("workspace.surveys.edit.issue_show_if", { message }),
    location: element
      ? t("workspace.surveys.edit.issue_location_question", {
          blockNumber: blockIndex + 1,
          questionNumber: (elementIndex ?? 0) + 1,
        })
      : t("workspace.surveys.edit.block_n", { blockNumber: blockIndex + 1 }),
  });
};

const getIssuePath = (issue: TDescribableIssue): TPath =>
  issue.path.filter((part): part is string | number => typeof part !== "symbol");

// Where a survey-level problem most likely lives, by the first segment of its path.
const SURVEY_LEVEL_TABS = new Map<string, TIssueTab>([
  ["customCss", "styling"],
  ["styling", "styling"],
  ["languages", "language"],
  ["followUps", "followUps"],
  ["triggers", "settings"],
  ["segment", "settings"],
  ["autoComplete", "settings"],
  ["closeOn", "settings"],
  ["publishOn", "settings"],
  ["surveyClosedMessage", "settings"],
  ["displayOption", "settings"],
  ["displayIntervalDays", "settings"],
  ["displayLimit", "settings"],
  ["displayPercentage", "settings"],
  ["recontactDays", "settings"],
  ["autoClose", "settings"],
  ["delay", "settings"],
  ["pin", "settings"],
  ["recaptcha", "settings"],
]);

const mapEndingIssue = (
  issue: TDescribableIssue,
  survey: TSurvey,
  path: TPath,
  t: TFunction
): TEditorIssue[] => {
  const endingIndex = typeof path[1] === "number" ? path[1] : -1;
  const ending = survey.endings[endingIndex];
  const location = t("workspace.surveys.edit.issue_location_ending", { number: endingIndex + 1 });
  // An empty redirect URL is reported twice (the format check and the "cannot be empty" check): keep the
  // second, and drop the "Ending card N:" the schema puts in front, since the location already says it.
  if (
    path[2] === "url" &&
    ending?.type === "redirectToUrl" &&
    !ending.url?.trim() &&
    /must start with/i.test(issue.message)
  )
    return [];
  const message = issue.message.replace(/^Ending card \d+:\s*/i, "");
  return [mapCardIssue({ ...issue, message }, ending?.id ?? null, path.slice(2), location, t)];
};

/** A problem about the survey as a whole: it names the tab it most likely lives on. */
const mapSurveyLevelIssue = (issue: TDescribableIssue, root: string | number | undefined, t: TFunction) => {
  // The schema's "Response limit must be greater than 0": the same problem, field and words as the rule check
  // below, so the two merge and the Response options card can mark the field.
  if (root === "autoComplete") {
    return withKey({
      tab: "settings",
      targetId: null,
      level: "field",
      field: "responseLimit",
      message: t("workspace.surveys.edit.response_limit_can_t_be_set_to_0"),
      location: null,
    });
  }
  const known = typeof root === "string" ? SURVEY_LEVEL_TABS.get(root) : undefined;
  const fallbackTab: TIssueTab = isConditionalLogicMessage(issue.message) ? "flow" : "elements";

  return withKey({
    tab: known ?? fallbackTab,
    targetId: null,
    level: "question",
    field: typeof root === "string" ? root : null,
    message: toFlowTabMessage(issue.message, t("workspace.surveys.edit.flow.tab")),
    location: null,
  });
};

const mapElementIssue = (
  issue: TDescribableIssue,
  survey: TSurvey,
  path: TPath,
  [blockIndex, elementIndex]: [number, number],
  t: TFunction
): TEditorIssue[] => {
  const element = survey.blocks[blockIndex]?.elements[elementIndex];
  if (!element) return [];
  const location = t("workspace.surveys.edit.issue_location_question", {
    blockNumber: blockIndex + 1,
    questionNumber: elementIndex + 1,
  });
  const field = toSchemaFieldKey(splitFieldPath(path.slice(4)).field);

  const codeMessage = describeCodeIssueAtPath(survey, path, t);
  if (codeMessage) {
    return [
      withKey({
        tab: "elements",
        targetId: element.id,
        level: "field",
        field: "code",
        message: codeMessage,
        location,
      }),
    ];
  }

  return [
    withKey({
      tab: "elements",
      targetId: element.id,
      level: field && !COLLECTION_FIELDS.has(field) ? "field" : "question",
      field,
      message: getFieldIssueMessage(issue, field, { isCard: false, elementType: element.type }, t),
      location,
    }),
  ];
};

/** A problem under one block, or null when the path is not one the editor knows a place for. */
const mapBlockIssue = (
  issue: TDescribableIssue,
  survey: TSurvey,
  path: TPath,
  blockIndex: number,
  t: TFunction
): TEditorIssue[] | null => {
  const block = survey.blocks[blockIndex];

  // A fallback pointing at a block that is gone is reported on the block itself, not under `logicFallback`: it is
  // a rule problem (translated, on the block's Flow row), not a show-if.
  const params = (issue as { params?: { missingLogicDestination?: string } }).params;
  if (params?.missingLogicDestination === "fallback" && block) {
    return mapRuleIssue(issue, survey, [block.id], t);
  }

  // Rules and show-ifs live on the Flow tab, wherever in the survey's path the schema found them.
  const isRuleOrFallback = path[2] === "logic" || path[2] === "logicFallback";
  if (path.includes("showIf") || (!isRuleOrFallback && isConditionalLogicMessage(issue.message))) {
    return [mapShowIfIssue(issue, survey, path, t)];
  }

  if (path[2] === "elements" && typeof path[3] === "number") {
    return mapElementIssue(issue, survey, path, [blockIndex, path[3]], t);
  }

  if ((path[2] === "buttonLabel" || path[2] === "backButtonLabel") && block) {
    return [
      withKey({
        tab: "elements",
        targetId: block.id,
        level: "field",
        field: path[2],
        message: getFieldIssueMessage(issue, path[2], { isCard: false }, t),
        location: t("workspace.surveys.edit.block_n", { blockNumber: blockIndex + 1 }),
      }),
    ];
  }

  if (path[2] === "name" && block) {
    return [
      withKey({
        tab: "elements",
        targetId: block.id,
        level: "field",
        field: "name",
        message: t("workspace.surveys.edit.issue_enter_block_name"),
        location: t("workspace.surveys.edit.block_n", { blockNumber: blockIndex + 1 }),
      }),
    ];
  }

  if (path[2] === "logic") {
    const rules = typeof path[3] === "number" ? [block?.logic?.[path[3]]] : (block?.logic ?? []);
    return mapRuleIssue(
      issue,
      survey,
      rules.flatMap((rule) => (rule ? [rule.id] : [])),
      t
    );
  }

  return path[2] === "logicFallback" ? mapRuleIssue(issue, survey, [], t) : null;
};

/** A missing welcome headline is reported on the card itself (no child path); show it on the headline field. */
const getWelcomeFieldPath = (issue: TDescribableIssue, path: (string | number)[]) =>
  path.length === 1 && issue.code === "custom" ? ["headline"] : path.slice(1);

/** Turns one schema issue into editor issues. */
const mapZodIssue = (issue: TDescribableIssue, survey: TSurvey, t: TFunction): TEditorIssue[] => {
  const path = getIssuePath(issue);
  const [root] = path;

  if (root === "blocks" && typeof path[1] === "number") {
    const found = mapBlockIssue(issue, survey, path, path[1], t);
    if (found) return found;
  }

  if (root === "startLogic") {
    const rule = typeof path[1] === "number" ? survey.startLogic?.[path[1]] : undefined;
    return mapRuleIssue(issue, survey, rule ? [rule.id] : [], t);
  }

  if (root === "welcomeCard") {
    return [mapCardIssue(issue, "start", getWelcomeFieldPath(issue, path), t("common.welcome_card"), t)];
  }

  if (root === "endings") {
    return mapEndingIssue(issue, survey, path, t);
  }

  if (root === "showConditions") {
    return [
      withKey({
        tab: "settings",
        targetId: null,
        level: "question",
        field: "showConditions",
        message: t("workspace.surveys.edit.show_conditions.invalid"),
        location: null,
      }),
    ];
  }

  return [mapSurveyLevelIssue(issue, root, t)];
};

/** The languages a "missing translation" schema issue is about; none for any other issue. */
const getMissingLanguageCodes = (issue: TDescribableIssue, path: TPath): string[] => {
  const fromIssue = getInvalidLanguageCodes(issue);
  if (fromIssue.length) return fromIssue;

  const pathLanguage =
    path[0] === "blocks" && path[2] === "elements" ? splitFieldPath(path.slice(4)).languageCode : undefined;
  return pathLanguage && pathLanguage !== "default" ? [pathLanguage] : [];
};

// One condition missing its value is reported twice (once for the operand, once for its type): it is one
// problem to fix, so only the first report of each show-if is kept.
const isRepeatedShowIf = (found: TEditorIssue, kept: TEditorIssue[]): boolean =>
  found.tab === "flow" &&
  !!found.field?.endsWith("showIf") &&
  kept.some(
    (issue) => issue.tab === "flow" && issue.targetId === found.targetId && issue.field === found.field
  );

/**
 * Everything the survey schema objects to, in the editor's words. `isStoredCtaUrl` names the CTA URLs the
 * stored survey already holds, which the save keeps (ENG-2586). ENG-7539: the segment's filters are read
 * as the editor holds them (`ZSurveyWithEditedSegment`): a locked rule may name no survey this viewer sees,
 * and the save puts the hidden ones back.
 */
export const getSchemaIssues = (
  survey: TSurvey,
  t: TFunction,
  locale: string,
  isStoredCtaUrl?: TSurveyRefinementOptions["isStoredCtaUrl"]
): TEditorIssue[] => {
  const schema = isStoredCtaUrl ? getZSurveyWithEditedSegment({ isStoredCtaUrl }) : ZSurveyWithEditedSegment;
  const parsed = schema.safeParse(withPageDates(survey));
  if (parsed.success) return [];

  const issues: TEditorIssue[] = [];
  const missingByLanguage = new Map<string, number>();

  for (const zodIssue of parsed.error.issues) {
    const issue = zodIssue as unknown as TDescribableIssue;

    // "German is missing 3 translations": counted here, reported once per language below.
    const codes = getMissingLanguageCodes(issue, getIssuePath(issue));
    if (codes.length) {
      for (const code of codes) missingByLanguage.set(code, (missingByLanguage.get(code) ?? 0) + 1);
      continue;
    }

    // After the translation check above, which tells a duplicate-labels issue by its English sentence.
    for (const found of mapZodIssue(withDuplicateLabelsMessage(issue, t, locale), survey, t)) {
      if (!isRepeatedShowIf(found, issues)) issues.push(found);
    }
  }

  // The Language tab's own count, so both places name one number. The schema's is lower: it skips the texts
  // that may stay empty, and names one language when several lack the same text.
  const texts = missingByLanguage.size > 0 ? toTranslationTexts(extractTranslatableStrings(survey, t)) : [];
  for (const [languageCode, schemaCount] of missingByLanguage) {
    const count = getMissingTexts(texts, languageCode).length || schemaCount;
    issues.push(
      withKey({
        tab: "language",
        targetId: null,
        level: "question",
        field: null,
        languageCode,
        message: t("workspace.surveys.edit.issue_language_missing_translations", {
          language: getLanguageLabel(languageCode, locale) ?? languageCode,
          count,
        }),
        location: null,
      })
    );
  }

  return issues;
};
