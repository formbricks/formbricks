/**
 * `get_survey`'s `outline` view and `blockIds` filter (ENG-7264 #5), MCP-only projections of the v3 survey
 * resource. A 30-block survey is ~15k tokens in full; to find the block or element an edit targets an agent
 * needs ids, types, codes and how much logic hangs where, not every label in every language.
 */
import { getTextContent } from "@formbricks/types/surveys/validation";
import { isUnknownArray } from "@/lib/utils/object";
import { mapJsonResponseBody } from "./json-response";

type TRecord = Record<string, unknown>;

/** Headlines are cut to this many characters in the outline: enough to recognise a question. */
export const MCP_SURVEY_OUTLINE_HEADLINE_MAX = 80;

/** Characters of a headline parsed for its text; markup makes the visible text shorter than the source. */
const HEADLINE_PARSE_MAX = 2000;

const isRecord = (value: unknown): value is TRecord =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const records = (value: unknown): TRecord[] => (Array.isArray(value) ? value.filter(isRecord) : []);

const lengthOf = (value: unknown): number | undefined => (Array.isArray(value) ? value.length : undefined);

/**
 * Single conditions in a condition group, however deeply nested; a group has `conditions`, a condition
 * not. Iterative: a caller can nest a valid tree hundreds of levels deep (the request's depth cap), and
 * the outline must count every condition, not stop reporting at some depth (ENG-7264).
 */
const countConditions = (group: unknown): number => {
  if (!isRecord(group) || !isUnknownArray(group.conditions)) return 0;
  let count = 0;
  const open: unknown[] = [...group.conditions];
  while (open.length > 0) {
    const item = open.pop();
    if (!isRecord(item)) continue;
    if (isUnknownArray(item.conditions)) open.push(...item.conditions);
    else count += 1;
  }
  return count;
};

const truncate = (text: string): string =>
  text.length > MCP_SURVEY_OUTLINE_HEADLINE_MAX
    ? `${text.slice(0, MCP_SURVEY_OUTLINE_HEADLINE_MAX - 1)}…`
    : text;

/** The headline in the survey's default language, or the first language present (after a `lang` filter). */
const headlineText = (headline: unknown, defaultLanguage: unknown): string | undefined => {
  if (!isRecord(headline)) return undefined;
  const preferred = typeof defaultLanguage === "string" ? headline[defaultLanguage] : undefined;
  const text =
    typeof preferred === "string" ? preferred : Object.values(headline).find((v) => typeof v === "string");
  // Bound the parse first: a headline can be as long as the request body, and only 80 characters are kept.
  return typeof text === "string" ? truncate(getTextContent(text.slice(0, HEADLINE_PARSE_MAX))) : undefined;
};

const withDefined = (entries: Record<string, unknown>): TRecord =>
  Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== undefined));

const ruleCount = (validation: unknown): number =>
  isRecord(validation) ? (lengthOf(validation.rules) ?? 0) : 0;

const outlineElement = (element: TRecord, defaultLanguage: unknown): TRecord =>
  withDefined({
    id: element.id,
    type: element.type,
    code: element.code,
    headline: headlineText(element.headline, defaultLanguage),
    required: element.required,
    choiceCount: lengthOf(element.choices),
    rowCount: lengthOf(element.rows),
    columnCount: lengthOf(element.columns),
    fieldCount: lengthOf(element.fields),
    optionsCopiedFrom: element.optionsCopiedFrom,
    showIfConditionCount: countConditions(element.showIf),
    // A form's rules sit on its fields.
    validationRuleCount: [element, ...records(element.fields)].reduce(
      (count, owner) => count + ruleCount(owner.validation),
      0
    ),
  });

const outlineBlock = (block: TRecord, defaultLanguage: unknown): TRecord => {
  const logic = records(block.logic);
  return withDefined({
    id: block.id,
    name: block.name,
    showIfConditionCount: countConditions(block.showIf),
    logicRuleCount: logic.length,
    logicConditionCount: logic.reduce((count, rule) => count + countConditions(rule.conditions), 0),
    elements: records(block.elements).map((element) => outlineElement(element, defaultLanguage)),
  });
};

/** The outline of a v3 survey resource, its `blocks` already filtered by {@link filterSurveyBlocks}. */
export function surveyOutline(data: TRecord): TRecord {
  const defaultLanguage = data.defaultLanguage;
  return withDefined({
    id: data.id,
    name: data.name,
    type: data.type,
    status: data.status,
    updatedAt: data.updatedAt,
    defaultLanguage,
    blocks: records(data.blocks).map((block) => outlineBlock(block, defaultLanguage)),
    endings: records(data.endings).map((ending) => withDefined({ id: ending.id, type: ending.type })),
    startLogicRuleCount: lengthOf(data.startLogic),
  });
}

export type TSurveyBlockFilter = { requested: string[]; blockCount: number; missing: string[] };

/**
 * Keep only the blocks named in `blockIds`, in survey order. The filter report travels next to `data`, never
 * in it, so the resource keeps its shape and a caller can tell a filtered survey from a whole one.
 */
export function filterSurveyBlocks(
  data: TRecord,
  blockIds: readonly string[]
): { data: TRecord; blockFilter: TSurveyBlockFilter } {
  const blocks = records(data.blocks);
  const wanted = new Set(blockIds);
  const present = new Set(blocks.map((block) => block.id));
  return {
    data: { ...data, blocks: blocks.filter((block) => typeof block.id === "string" && wanted.has(block.id)) },
    blockFilter: {
      requested: [...wanted],
      blockCount: blocks.length,
      missing: [...wanted].filter((id) => !present.has(id)),
    },
  };
}

/** `get_survey`'s `blockIds` filter and `outline` view (ENG-7264 #5); the full resource is passed through. */
export function projectSurveyResponse(
  response: Response,
  input: { blockIds?: readonly string[]; response_format?: string }
): Promise<Response> {
  const { blockIds, response_format: responseFormat } = input;
  if (!blockIds && responseFormat !== "outline") return Promise.resolve(response);

  return mapJsonResponseBody<{ data?: Record<string, unknown>; requestId?: string }>(response, (body) => {
    if (!body.data) return undefined;
    const filtered = blockIds ? filterSurveyBlocks(body.data, blockIds) : undefined;
    const data = filtered?.data ?? body.data;
    return {
      ...body,
      data: responseFormat === "outline" ? surveyOutline(data) : data,
      ...(filtered ? { blockFilter: filtered.blockFilter } : {}),
    };
  });
}
