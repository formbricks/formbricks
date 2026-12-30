import { SURVEY_STRUCTURE_ID_RULE } from "@formbricks/types/common";
import { FIELD_CODE_MAX_LENGTH } from "@formbricks/types/surveys/codes";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import {
  MAX_SERVER_FILLED_OPTIONS,
  formatFilledBytesLimit,
} from "@formbricks/types/surveys/copied-options-fill";
import {
  ZSurveyCesElement,
  ZSurveyCsatElement,
  ZSurveyOpenTextElementInputType,
  ZSurveyRatingElement,
} from "@formbricks/types/surveys/elements";
import { EXPRESSION_FUNCTIONS } from "@formbricks/types/surveys/expressions";
import { FORM_FIELDS_ELEMENT_TYPE, MAX_FORM_FIELDS } from "@formbricks/types/surveys/form-fields";
import { APPLICABLE_RULES } from "@formbricks/types/surveys/validation-rules";
import { V3_REQUEST_ARRAY_MAX_ITEMS } from "@/app/api/v3/lib/array-budget";
import { V3_SURVEY_DOCUMENT_MAX_BYTES } from "@/app/api/v3/surveys/stored-size";

/*
 * The survey document as the MCP survey-write tools describe it: block and element shapes, show-ifs,
 * logic, ids, validation rules, start logic and Embedded Data. Text only, read by `schemas.ts` into the
 * tools' input descriptions; kept apart so the schemas file stays the schemas.
 */

/**
 * The block and element shape, spelled out on the tool surface (ENG-2180).
 *
 * `blocks` is the one field a survey cannot omit, and it was advertised as a free-form object pointing
 * at a "v3 survey document contract" that no tool description defined. The only way to learn the
 * element types was to probe the live validator — and probing undercounts silently: one agent doing
 * exactly that reported 16 of the 17 types and had no way to know it had missed one.
 *
 * The list is derived from the enum the request is actually validated against, never restated, so the
 * advertised vocabulary cannot drift from the accepted one. `SURVEY_BLOCK_EXAMPLE` is asserted against
 * the real create schema in `schemas.test.ts` for the same reason — a worked example that stops
 * validating is worse than none.
 */
const SURVEY_ELEMENT_TYPES = Object.values(TSurveyElementTypeEnum).join(", ");

/** A complete, valid block. Kept minimal: every field here is one the schema requires, plus the optional `code`. */
export const SURVEY_BLOCK_EXAMPLE = {
  name: "Feedback",
  elements: [
    {
      id: "improve",
      code: "improve",
      type: "openText",
      headline: { "en-US": "What should we improve?" },
      required: false,
    },
  ],
};

/**
 * Show-if (ENG-6931), worked: a follow-up shown only when the answer above it on the same block
 * matches. Kept as data so a test can prove it still validates.
 */
export const SURVEY_SHOW_IF_EXAMPLE = {
  id: "clshowifgroup00000000001",
  connector: "and",
  conditions: [
    {
      id: "clshowifcond000000000001",
      leftOperand: { type: "element", value: "improve" },
      operator: "contains",
      rightOperand: { type: "static", value: "price" },
    },
  ],
};

/**
 * The per-type extra fields, read off the element schemas rather than restated.
 *
 * Restating them would reintroduce the drift this whole description exists to avoid, and would already
 * be wrong: `ZSurveyRatingElement.range` admits `6`, which the base element's optional `range` and
 * every prose description of it omit, while CSAT's is the literal `5` and CES's is `5` or `7`.
 * Deriving keeps the advertised values equal to the accepted ones by construction, the same rule
 * `SURVEY_ELEMENT_TYPES` follows.
 */
const RATING_SCALES = (ZSurveyRatingElement.shape.scale as unknown as { options: string[] }).options;
const RATING_RANGES = (
  ZSurveyRatingElement.shape.range as unknown as { options: { value: number }[] }
).options.map((option) => option.value);
const CSAT_SCALES = (ZSurveyCsatElement.shape.scale as unknown as { options: string[] }).options;
const CSAT_RANGE = (ZSurveyCsatElement.shape.range as unknown as { value: number }).value;
const CES_SCALES = (ZSurveyCesElement.shape.scale as unknown as { options: string[] }).options;
const CES_RANGES = (ZSurveyCesElement.shape.range as unknown as { options: { value: number }[] }).options.map(
  (option) => option.value
);

/**
 * Block logic and Set value expressions (ENG-6935, ADR 0030 / 0031), described for agents. The
 * function list is read off the schema's catalogue, so the advertised functions are the accepted ones.
 */
const SURVEY_LOGIC_DESCRIPTION = [
  "Block logic: a block's `logic` is a list of rules `{ id, conditions, actions[] }`; `conditions` is a",
  "group `{ id, connector: and|or, conditions[] }` of conditions `{ id, leftOperand, operator, rightOperand? }`",
  "or nested groups, and an empty group always matches. Operands are `{ type: element|variable|",
  "hiddenField|reserved|static, value }` (element id, computed or ingested storage key, reserved name).",
  "A matrix row condition names the row and column by id next to their 0-based positions: left",
  '`{ type: "element", value: <matrix id>, meta: { row: "1", rowId: <row id> } }`, right',
  '`{ type: "static", value: "2", columnId: <column id> }` (isAnyOf: `value: ["0","2"], columnIds: [..]`).',
  "Ids win over positions, survive reordering, and must exist in the matrix; positions alone are accepted.",
  "Actions: `jumpToBlock` (target block or ending id), `requireAnswer` (target element id) and",
  "`calculate` (`variableId` = a computed field's storageKey). Set value is a `calculate` with",
  '`operator: "assign"` and `value: { type: "expression", value: <tree> }`; the tree is a leaf (an operand,',
  "or `static` number/text) or `{ type: call, fn, args[] }` with fn one of",
  `${EXPRESSION_FUNCTIONS.join(", ")}.`,
  "add/multiply/min/max take 2–50 numbers, subtract/divide exactly 2, round a number and optional fixed",
  "decimals 0–10, abs 1, ifEmpty a value and a same-type fallback, concat 2–50 values (to text), now none",
  "(UTC ISO timestamp), daysBetween 2 dates (UTC calendar days). Answers: rating/nps/csat/ces and number",
  "openText are numbers, other openText text, date a date, multipleChoiceSingle its answer code (text);",
  "other types can't be used. Empty in, empty out (use ifEmpty for defaults); ÷ 0 gives empty; an empty",
  "result clears the field. The result must match the field's dataType (number, string or date); text in",
  "arithmetic is refused. At most 12 levels and 200 nodes. A boolean (true/false) computed field takes no",
  'expression: set it with `operator: "assign"` and `value: { type: "static", value: true|false }` or a',
  "`variable` / `hiddenField` operand naming another boolean field. Example `score = round(q1 + q2 * 2)`:",
  `${JSON.stringify({
    type: "call",
    fn: "round",
    args: [
      {
        type: "call",
        fn: "add",
        args: [
          { type: "element", value: "q1" },
          {
            type: "call",
            fn: "multiply",
            args: [
              { type: "element", value: "q2" },
              { type: "static", value: 2 },
            ],
          },
        ],
      },
    ],
  })}.`,
].join(" ");

/**
 * Which ids the server mints (ENG-7264 #4, `apps/web/app/api/v3/surveys/generated-ids.ts`) and the rule
 * the structural ones follow. "cuid2" made agents invent fake cuid2s or send `blk_a1`.
 */
const SURVEY_ID_RULES_DESCRIPTION = [
  "every id is optional on create_survey and in an inserted block — the server generates the ids of blocks,",
  "elements, options, form fields, matrix rows and columns, endings, rules, conditions, actions and validation rules you",
  "leave out. Send an id only when something in the same call refers to it (a jump target, a condition operand,",
  "an `after` anchor, `optionsCopiedFrom`). On patch_survey and a block `update`, blocks, elements, options,",
  "form fields, matrix rows and columns, endings and variables must keep their ids, since stored answers, response",
  "endings, variable values, the record of which blocks a respondent saw and start-at links are keyed by them;",
  "rule, condition, action and validation-rule ids are still generated. Element ids allow letters, digits, `_`",
  "and `-` and may not be a reserved link parameter (`userId`, `source`, `suid`, ...) or an object-prototype",
  "name; form field ids letters, digits, `_` and `-`; option and validation-rule ids are any",
  `string; block, ending, variable, rule, condition and action ids allow ${SURVEY_STRUCTURE_ID_RULE}.`,
].join(" ");

/**
 * Which validation rule types each element type takes (ENG-7264 #3), read from `APPLICABLE_RULES` so the
 * list cannot drift from what the editor offers. Without `formFields`, whose rules sit on each field. Agents guessed names (`maxRanks`) without it.
 */
const SURVEY_VALIDATION_RULES_DESCRIPTION = [
  "Validation: an element may carry `validation: { logic: and|or, rules: [{ type, params, field? }] }`.",
  "Rule types by element type:",
  `${Object.entries(APPLICABLE_RULES)
    .filter(([elementType, rules]) => rules.length > 0 && elementType !== FORM_FIELDS_ELEMENT_TYPE)
    .map(([elementType, rules]) => `${elementType}: ${rules.join(", ")}`)
    .join("; ")}.`,
  "Other element types take no validation rules. An `openText` rule should suit its `inputType` (the value rules",
  "for `number`), and an `address` or `contactInfo` rule names its sub-field in `field`.",
].join(" ");

/** The Form fields element, whose fields are answers of their own. The input types are the schema's. */
const SURVEY_FORM_FIELDS_DESCRIPTION = [
  "Form fields: a `formFields` element asks for several short text answers on one card, in",
  `\`fields: [{ id?, label, placeholder?, required?, inputType?, longAnswer?, code?, validation? }]\` (1 to ${String(MAX_FORM_FIELDS)}),`,
  `with \`inputType\` one of ${ZSurveyOpenTextElementInputType.options.join("|")} (\`text\` when omitted) and \`validation\` as on an`,
  "`openText` of that input type. Use it for labelled answers such as Organization name and Website;",
  "`contactInfo` and `address` have fixed fields. `required` is set per field, and the element's own is derived",
  `from it. A field \`code\` (at most ${String(FIELD_CODE_MAX_LENGTH)} characters, \`<question code>_1\` when omitted) names the field in exports and`,
  "webhooks, follows the question code rules and is locked with them. A condition reads one field with",
  '`leftOperand: { "type": "element", "value": "<element id>", "meta": { "fieldId": "<field id>" } }` and the',
  "operators of an `openText` of its input type; without `meta` it takes only `isSubmitted` and `isSkipped`. Recall one",
  "field with `#recall:<element id>.<field id>/fallback:<text>#`.",
].join(" ");

export const SURVEY_BLOCKS_DESCRIPTION = [
  "Survey blocks. A block is `{ name, elements[], id? }` and an element is `{ id?, type, headline, ... }`,",
  `where \`type\` is one of: ${SURVEY_ELEMENT_TYPES}.`,
  `Ids: ${SURVEY_ID_RULES_DESCRIPTION}`,
  `A survey may be at most ${String(V3_SURVEY_DOCUMENT_MAX_BYTES / (1024 * 1024))} MiB as JSON once written, the ids and copies the server fills in included, so it can still be saved in the editor (\`limit_exceeded\` at \`blocks\`). A survey already past it can still be edited when the edit does not grow it, and renamed or published.`,
  "Element ids become immutable once the survey leaves draft. Every element except `cta` may carry an optional `code` (the question code",
  "used in exports and links), and every choice, matrix row/column and picture choice an optional `code`",
  "(the answer code). Codes start with a lowercase letter (answer codes may start with a digit) followed",
  "by lowercase letters, digits and `_`, with no `__` and no trailing `_`, at most 30 (question) or 20",
  "(answer) characters; they may not be SPSS reserved words (all, and, by, eq, ge, gt, le, lt, ne, not,",
  "or, to, with) or export column names (response_id, language, outcome, ...). Question codes are unique",
  "across the survey, its Embedded Data names and other questions' ids; answer codes are unique within",
  "their question. Once the survey leaves draft (active, paused, completed or scheduled) question codes,",
  "answer codes, question types and option text in every language are locked, and an option that existed",
  "at launch cannot be deleted (`immutable_*` errors); new questions and options can still be added.",
  "After publication, a new question's `q<number>` must exceed the highest saved number, even across",
  "gaps and deletions. Omit `code` to let Formbricks assign the next available number.",
  'Translatable fields are keyed by locale code — `{ "en-US": "..." }` — and',
  "must carry every configured language; the internal `default` key is rejected. Each element type adds",
  `its own required fields: a \`rating\` needs \`scale\` (${RATING_SCALES.join("|")}) and \`range\``,
  `(${RATING_RANGES.join("|")}); a \`csat\` needs \`scale\` (${CSAT_SCALES.join("|")}) and a \`range\` of`,
  `${CSAT_RANGE}; a \`ces\` needs \`scale\` (${CES_SCALES.join("|")}) and a \`range\` of`,
  `${CES_RANGES.join(" or ")}; a \`pictureSelection\` needs two or more choices. A missing or invalid`,
  "field is reported at its path, such as `blocks.0.elements.0.scale`, so fix the field it names.",
  SURVEY_FORM_FIELDS_DESCRIPTION,
  "Show-if: a block or an element may carry an optional `showIf`, a condition group in the block `logic`",
  "format (`{ id, connector: and|or, conditions: [{ id, leftOperand: { type: element|variable|hiddenField|reserved,",
  "value }, operator, rightOperand? } or a nested group] }`), and is shown only when it matches; an empty group",
  "or none means always shown. A block whose show-if fails, or whose elements are all hidden, is skipped and its",
  "`logic` still runs as if submitted with no answers. A hidden element is not validated (a hidden required",
  "element never blocks) and its answer is not submitted. Reference rule: a block's show-if may use answers from",
  "earlier blocks only; an element's show-if from earlier blocks and elements above it in the same block, never",
  "itself or anything below (`misordered_reference` at the exact condition path).",
  `Example element show-if: ${JSON.stringify(SURVEY_SHOW_IF_EXAMPLE)}.`,
  "Option show-if and Hidden: each choice (single select, multi select, ranking, picture selection) and each",
  "matrix row and column may carry its own `showIf` (same format; it may use what its element's show-if may,",
  "never its own element) and `hidden: true`. A Hidden option is never offered, whatever its show-if says; on a",
  "published survey hide an option instead of deleting it (deleting a launch option is refused), which keeps its",
  "id, code and earlier answers. A question left with no option to offer is skipped. Both are allowed on",
  "published surveys. Ranking conditions may use `includesOneOf` / `includesAllOf` / `doesNotIncludeOneOf` /",
  '`doesNotIncludeAllOf` with option ids ("was ranked").',
  'Copied options ("only the brands you know"): a single select, multi select or ranking may set',
  "`optionsCopiedFrom` to the id of an earlier choice element (earlier block, or above it in the same block), and",
  "a picture selection to an earlier picture selection. Leave `choices` out and the server writes the copies for a",
  "question this write adds (create_survey, patch_survey and edit_survey_blocks alike); a question already in the",
  "survey, or one that sends any `choices` (the fixed `other` / `none` alone included), is left as sent: to",
  "have an own Other or None next to the copies, write all the options yourself.",
  `One write may have the server fill at most ${MAX_SERVER_FILLED_OPTIONS.toLocaleString("en-US")} options in all and ${formatFilledBytesLimit()} of`,
  `copied options, and one question at most ${V3_REQUEST_ARRAY_MAX_ITEMS.toLocaleString("en-US")} options. A copy keeps the`,
  'source option\'s `id` and `code` and carries the show-if "picked in the source":',
  '`{ "connector": "and", "conditions": [{ "leftOperand": { "type": "element", "value": "<source id>" },',
  '"operator": "includesOneOf", "rightOperand": { "type": "static", "value": ["<same option id>"] } }] }`',
  "(`equals` with the id as a string when the source is a single select). Fixed options may sit next to the copies,",
  'such as "None of these" with id `none`; their codes are filled with the next code free in both elements, and a',
  "copy's code always follows its source's. Matrix rows are never copied: give them a row `showIf` instead, or set",
  '`rowsShownIf: { "element": "<earlier matrix id>", "columnId": "<its column id>" }` on the matrix and give it the',
  "source's row ids: each row is then shown only when the same row of that matrix was answered with that column",
  "(the server writes the row show-ifs; the key is not stored).",
  "When the source has an `other` option and the copying element has its own `other`, the text the respondent",
  'typed into the source\'s "Other" takes the place of the element\'s "Other" as an ordinary option, ready to pick',
  '(it stores the text, read as "Other" plus text). Only the text moves; with no text, the element\'s own "Other" shows.',
  "Block rules (`logic`) run when the block is submitted; their actions are `jumpToBlock` (a block or ending id),",
  "`requireAnswer` (a later element id), `calculate` (set a computed field) and `markLowQuality`,",
  '`{ "objective": "markLowQuality" }` with no target: when the rule fires the response is marked',
  "Low quality, as a reviewer would mark it (it leaves the Analysis export and Dashboards and can be restored);",
  "the respondent sees nothing and carries on. `preselectAnswer` opens a later question with an answer already",
  'given: `{ "objective": "preselectAnswer", "target": "<element id>", "value": { "type": "choices",',
  '"choiceIds": ["<option id>"] } }` for a multipleChoiceSingle (exactly one, never `other`) or multipleChoiceMulti,',
  '`"value": { "type": "static", "value": "<text>" }` for an openText (a number as text when it takes a number).',
  "Option ids, not labels, so it works in every language. The respondent can change it; the response stores only",
  "what they submit, so a question on a page they never see stays unanswered. It never sets a computed field.",
  SURVEY_VALIDATION_RULES_DESCRIPTION,
  `Example block: ${JSON.stringify(SURVEY_BLOCK_EXAMPLE)}`,
  SURVEY_LOGIC_DESCRIPTION,
].join(" ");

/**
 * Rules before the first question (ENG-6932, json-shapes.md section 4). Spelled out because the tool
 * surface otherwise never says what a rule is, and these differ from block rules in what they may do.
 */
export const START_LOGIC_DESCRIPTION = [
  "Rules before the first question (`startLogic`): run as soon as the survey loads, before the welcome card,",
  "and also when a start-at link skips ahead. Same rule shape as `blocks[].logic`:",
  "`{ id?, conditions: { id?, connector: and|or, conditions[] }, actions[] }`, ids generated when omitted.",
  "Allowed actions: `jumpToBlock` to a block id, or to an ending id to screen the respondent out (they see only",
  "that ending, and a finished response is stored that counts as completed), `calculate` to set a",
  "computed field (variable), and `markLowQuality` with no target, which marks the response Low quality with",
  "its first write (a screen-out's finished response included), for example for a known-bad panel source, and",
  "`preselectAnswer`, which opens any single select, multi select or free text question, the first one included,",
  "with an answer already given (same shape as in block rules).",
  "`requireAnswer` and any other action are refused, with the exact path.",
  "Conditions and values may read `hiddenField` (URL parameters), `variable` and `reserved` operands only:",
  "nothing has been answered yet, so an `element` operand is refused. The first jump wins; every calculate",
  "runs; with no jump the respondent goes to the first block (or the start-at target).",
  'Example: [{ "conditions": { "connector": "and", "conditions": [{',
  '"leftOperand": { "type": "hiddenField", "value": "panel_id" }, "operator": "isNotSet" }] },',
  '"actions": [{ "objective": "jumpToBlock", "target": "<ending id>" }] }].',
].join(" ");

/**
 * Typed Embedded Data (ENG-6930), described once for create, patch and validate. The legacy
 * `variables` / `hiddenFields` stay accepted and are derived from these when both are absent.
 */
export const SURVEY_EMBEDDED_FIELDS_DESCRIPTION = [
  "Typed Embedded Data fields: `{ storageKey?, key?, name, source, dataType?, defaultValue?, locked? }`.",
  "`source` is `computed` (set by logic: `variable` operands and calculate actions name its storageKey, letters,",
  "digits, `_` and `-` — but a `number` or `string` computed field's storageKey is also its legacy variable id, so",
  "those must be lowercase a–z and 0–9 only; generated as lowercase a–z and 0–9 when omitted; dataType string, number, boolean or date — a date is set with a Set value",
  "expression, a boolean (true/false) only with a one-step assign of true, false or another boolean field,",
  "and both are left out of the legacy `variables`) or `ingested` (arrives by URL parameter or SDK:",
  "`hiddenField` operands name its storageKey, which defaults to its name; dataType string, number, boolean",
  "or date; only these can be `locked`). Link a workspace library field by sending `{ key }` alone: the",
  "server fills in its definition (list_embedded_data_fields has the keys, create_embedded_data_fields adds one). This list is the survey's complete set and the legacy",
  "`variables` / `hiddenFields` are derived from it; send either format, or both describing the same",
  "fields — a mismatch is refused with 400 naming the path.",
].join(" ");
