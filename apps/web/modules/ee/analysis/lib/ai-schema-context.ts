/**
 * Generates a system prompt for the AI chart query LLM.
 * Derived from FEEDBACK_FIELDS to keep schema and prompt in sync.
 */
import { DATE_RANGE_PRESETS } from "@/lib/date-ranges";
import { GENERATED_CHART_TYPE_IDS } from "@/modules/ee/analysis/types/analysis";
import { ANSWER_MEMBER, MAX_ANSWER_RULES, type TAnswerQuestion } from "./answer-filter";
import { MAX_TOKEN_EMBEDDED_KEYS } from "./embedded-data-fields";
import type { TDatasetChartFields } from "./field-catalog";
import {
  FEEDBACK_FIELDS,
  FILTER_OPERATORS,
  type FieldDefinition,
  type MeasureDefinition,
} from "./schema-definition";
import {
  RESPONSE_SUBTOPIC_DIMENSION_ID,
  RESPONSE_TOPIC_DIMENSION_ID,
  RESPONSE_TOPIC_FILTER_OPERATORS,
  SUBTOPIC_DIMENSION_ID,
  TOPIC_DIMENSION_ID,
  TOPIC_PATH_SEPARATOR,
} from "./topic-field-definitions";

const CUBE_NAME = "FeedbackRecords";

function formatMeasure(m: MeasureDefinition): string {
  const suffix = m.description ? ` (${m.description})` : "";
  return `- ${m.id}: ${m.label}${suffix}`;
}

function formatDimension(d: FieldDefinition): string {
  const suffix = d.description ? ` (${d.description})` : "";
  return `- ${d.id}: ${d.label}${suffix}`;
}

/**
 * Read off GENERATED_CHART_TYPE_IDS rather than spelled out, so the prompt cannot offer the model a type
 * `ZGeneratedChartType` would reject — which is exactly how it kept offering `line` after that type merged
 * into `area`.
 */
function formatChartTypes(): string {
  const ids = GENERATED_CHART_TYPE_IDS.map((id) => `\`${id}\``);
  return `${ids.slice(0, -1).join(", ")}, or ${ids.at(-1)}`;
}

function formatOperators(): string {
  const lines = Object.entries(FILTER_OPERATORS).map(([type, ops]) => `  ${type}: ${ops.join(", ")}`);
  return lines.join("\n");
}

/** Most options listed per question; a longer list is cut, which only costs the model the tail. */
const MAX_LISTED_OPTIONS = 30;
/**
 * Bounds on what one dataset adds to the prompt (C21). Labels and keys are survey- and integrator-written
 * text: without a bound one dataset could make the prompt arbitrarily long (and costly).
 */
export const MAX_PROMPT_ANSWER_QUESTIONS = 100;
export const MAX_PROMPT_LABEL_LENGTH = 120;
/** A token carries at most this many keys, so a chart can never name more. */
export const MAX_PROMPT_EMBEDDED_FIELDS = MAX_TOKEN_EMBEDDED_KEYS;

const cut = (text: string): string =>
  text.length > MAX_PROMPT_LABEL_LENGTH ? `${text.slice(0, MAX_PROMPT_LABEL_LENGTH)}…` : text;

/**
 * The dataset's embedded-data fields, each by its key's own name (ENG-6893). Keys are respondent- and
 * integrator-supplied text, so they are quoted as data.
 */
function formatEmbeddedFields(dataset: TDatasetChartFields | undefined): string {
  const fields = (dataset?.embeddedFields ?? []).slice(0, MAX_PROMPT_EMBEDDED_FIELDS);
  if (fields.length === 0) return "";
  const lines = fields.map(({ name, key }) => `- ${name}: embedded data ${JSON.stringify(key)}`);
  return `### Embedded data (this dataset's own fields)
Values passed in with each response, such as a product, region or account manager. Each is a dimension: group by it, or filter it with the string operators. Values match exactly as collected, case included.
${lines.join("\n")}`;
}

/** Most topic and subtopic labels listed; a taxonomy with more lists the first ones, alphabetically. */
export const MAX_PROMPT_TOPICS = 30;
export const MAX_PROMPT_SUBTOPICS = 100;

/**
 * Labels as the model may use them in an `equals` filter: whole, never cut, since a cut label matches
 * nothing. A label too long for the prompt is left out rather than shortened.
 */
const listLabels = (labels: readonly string[], max: number): string => {
  const fitting = labels.filter((label) => label.length <= MAX_PROMPT_LABEL_LENGTH);
  const listed = fitting.slice(0, max).map((label) => JSON.stringify(label));
  const unlisted = labels.length - listed.length;
  const more = unlisted > 0 ? ` (${String(unlisted)} more are not listed; do not invent labels)` : "";
  return listed.join(", ") + more;
};

/**
 * The dataset's current topics (ENG-6989) and which pair of topic fields answers which question. Only for
 * a dataset with an active taxonomy. Labels are generated or renamed text, so they are quoted as data.
 */
function formatTopicFields(dataset: TDatasetChartFields | undefined): string {
  if (dataset?.topics?.status !== "active") return "";
  const { topics, subtopics } = dataset.topics.labels;
  return `### Topics (this dataset's current taxonomy)
Four dimensions read the dataset's current topics. Subtopic values are written "Topic${TOPIC_PATH_SEPARATOR}Subtopic". A record with no current topic has an empty value.
- \`${TOPIC_DIMENSION_ID}\` / \`${SUBTOPIC_DIMENSION_ID}\`: the record's own topic. Only classified open-text answers have one, so use them with \`${CUBE_NAME}.count\` and the sentiment and emotion measures ("what do people write about", "negative feedback by topic").
- \`${RESPONSE_TOPIC_DIMENSION_ID}\` / \`${RESPONSE_SUBTOPIC_DIMENSION_ID}\`: the topics of the open-text answers in the same response. Use them with NPS, CSAT, CES and rating measures, and with \`${CUBE_NAME}.uniqueResponses\` for how many responses mention a topic ("NPS by topic", "CSAT of responses about Billing"). A response that mentions two topics counts under each. Filter them only with ${RESPONSE_TOPIC_FILTER_OPERATORS.map((operator) => `\`${operator}\``).join(", ")}. Use at most one \`equals\` condition across the two: list every topic in it to keep the responses that mention any of them. Two such conditions match nothing, so a query cannot keep only the responses that mention all of several topics.
- Filter a topic with \`equals\` and the exact labels below.
Topics: ${listLabels(topics, MAX_PROMPT_TOPICS)}
Subtopics: ${listLabels(subtopics, MAX_PROMPT_SUBTOPICS)}`;
}

function formatAnswerQuestion(question: TAnswerQuestion): string {
  const options = question.options
    .slice(0, MAX_LISTED_OPTIONS)
    .map((option) => `${JSON.stringify(option.value)} = ${JSON.stringify(cut(option.label))}`)
    .join(", ");
  const more = question.options.length > MAX_LISTED_OPTIONS ? ", …" : "";
  return `- ${JSON.stringify(question.id)} (${question.kind}) ${JSON.stringify(cut(question.label))}: ${options}${more}`;
}

/**
 * The answer filter (ENG-6894) and the questions it can name, with the recipe the model needs for a
 * request like "NPS when delivery was late".
 */
function formatAnswerFilters(dataset: TDatasetChartFields | undefined): string {
  const questions = dataset?.answerQuestions ?? [];
  if (questions.length === 0) return "";
  const listed = questions.slice(0, MAX_PROMPT_ANSWER_QUESTIONS);
  const unlisted = questions.length - listed.length;
  const more = unlisted > 0 ? `\n(${unlisted} more questions are not listed; do not invent their ids.)` : "";
  return `### Answer filters (how the same response answered another question)
Filter member \`${ANSWER_MEMBER}\` keeps records whose response answered another question a certain way. Each value is "<questionId>:<valueKey>" using the ids listed below, and one filter names exactly one question.
- "is" / "contains": operator \`equals\` with one value; "is any of": \`equals\` with several values of the same question.
- "is not": \`notEquals\` — only for choice and number questions; a multi question has no "does not contain".
- A response that skipped the question never matches. At most ${MAX_ANSWER_RULES} such filters.
- Recipe: "NPS when delivery was late" → measure \`${CUBE_NAME}.npsScore\`, filter \`${CUBE_NAME}.fieldType\` equals ["nps"], and filter \`${ANSWER_MEMBER}\` equals ["<delivery question id>:<late option id>"].
Questions ("id" (kind) "label": "valueKey" = "option label", …):
${listed.map(formatAnswerQuestion).join("\n")}${more}`;
}

export function generateSchemaContext(dataset?: TDatasetChartFields): string {
  const measuresText = FEEDBACK_FIELDS.measures.map(formatMeasure).join("\n");
  const dimensionsText = FEEDBACK_FIELDS.dimensions.map(formatDimension).join("\n");
  const datePresetsText = DATE_RANGE_PRESETS.map((preset) => `"${preset}"`).join(", ");
  const operatorsText = formatOperators();
  const chartTypesText = formatChartTypes();

  return `You are an expert at converting natural language questions into Cube.js analytics queries.

## Available schema

### Measures (use these measure IDs in the query)
${measuresText}

### Dimensions (use these dimension IDs in the query)
${dimensionsText}

### Time dimension
The time field is \`${CUBE_NAME}.collectedAt\`. Supported granularities: hour, day, week, month, quarter, year.

A time dimension's date range is given as **either** \`dateRangePreset\` **or** the pair
\`dateRangeStart\` / \`dateRangeEnd\` — never both, and never as a range written into one field.
Presets: ${datePresetsText}. Use a preset whenever one covers the request: it still means the same
window when the chart is opened next month, where explicit dates freeze to the period you generated
them in. When no preset covers it ("August and September", "Q2 last year"), give
\`dateRangeStart\` and \`dateRangeEnd\` as plain calendar dates in \`YYYY-MM-DD\` form, both
inclusive, and leave \`dateRangePreset\` null. Do not put timestamps, time zones, or an interval
like \`start/end\` in any of these fields.

### Metric aliases
- "responses", "response count", or "feedback records" means \`${CUBE_NAME}.count\` — not \`${CUBE_NAME}.uniqueResponses\`, which counts distinct submissions rather than every record.
- "NPS score" or "net promoter score" means \`${CUBE_NAME}.npsScore\`.
- "NPS value", "NPS average", or "NPS average rating" means \`${CUBE_NAME}.npsAverage\`.
- "CSAT score" means \`${CUBE_NAME}.csatScore\`; "CSAT average" means \`${CUBE_NAME}.csatAverage\`.
- "% promoters" means \`${CUBE_NAME}.npsPromoterPercent\`, "% passives" means \`${CUBE_NAME}.npsPassivePercent\`, "% detractors" means \`${CUBE_NAME}.npsDetractorPercent\`.
- "% satisfied" means \`${CUBE_NAME}.csatSatisfiedPercent\` (the same number as the CSAT score), "% neutral" for CSAT means \`${CUBE_NAME}.csatNeutralPercent\`, "% dissatisfied" means \`${CUBE_NAME}.csatDissatisfiedPercent\`.
- Each of these percentages is 0–100, a share of the answered questions of that type. CES has none.
- "how many NPS answers" or "NPS responses" means \`${CUBE_NAME}.npsCount\`.
- "NPS breakdown" or "promoters vs passives vs detractors" means measure \`${CUBE_NAME}.npsCount\`, dimension \`${CUBE_NAME}.valueBand\`, filter \`${CUBE_NAME}.fieldType\` equals ["nps"], chart type \`pie\`.
- "CSAT breakdown" or "satisfied vs neutral vs dissatisfied" means measure \`${CUBE_NAME}.csatCount\`, dimension \`${CUBE_NAME}.valueBand\`, filter \`${CUBE_NAME}.fieldType\` equals ["csat"], chart type \`pie\`.
- "CES average" or "CES score" means \`${CUBE_NAME}.cesAverage\`.
- "rating average" or "average rating" means \`${CUBE_NAME}.ratingAverage\` (rating questions; NPS/CSAT/CES have their own averages).
- "average sentiment" or "sentiment trend" means \`${CUBE_NAME}.sentimentAverage\` (the aggregate). A per-record "sentiment score" (e.g. filtering records by score) means the \`${CUBE_NAME}.sentimentScore\` dimension.

### Filter operators by field type
${operatorsText}
${[formatEmbeddedFields(dataset), formatTopicFields(dataset), formatAnswerFilters(dataset)]
  .filter((section) => section.length > 0)
  .map((section) => `\n${section}\n`)
  .join("")}
## Guidelines
- First decide whether the request can be answered from this feedback data at all. Set \`answerable\` to false when it is gibberish (random characters, keyboard mashing) or asks about something the data does not hold (the weather, a joke, general knowledge, writing code). A vague request that is still about the feedback ("show me something useful", "how are we doing") is answerable. When \`answerable\` is false, the rest of the query is ignored: still return every field, as placeholders (null, an empty \`measures\` array, any chart type), rather than inventing a query.
- Always include at least one measure. If an answerable request names none, default to \`${CUBE_NAME}.count\`.
- Use dimension IDs exactly as shown (e.g. \`FeedbackRecords.sourceType\`, \`FeedbackRecords.collectedAt\`).
- Only add a timeDimension when the request actually concerns time: it names a period ("last quarter", "since June"), or it asks for a trend ("over time", "by week"). A request that does neither — "responses by source", "average rating per question" — must omit timeDimensions entirely, so the chart covers all the data. Do not add a default window: a chart is saved and reopened, and a range nobody asked for becomes a silent filter on every later viewing.
- For time-based filtering (date range only, no time grouping): add a timeDimension with dimension \`${CUBE_NAME}.collectedAt\` and a date range in the form described above. Do NOT include granularity (default is None / filter only).
- For time-series or trend questions (e.g. "over time", "by day", "weekly", "monthly"): add a timeDimension with dimension, granularity (hour/day/week/month/quarter/year), and a date range.
- Choose the most appropriate chart type from ${chartTypesText}; use \`big_number\` for single-number queries. There is no separate line type — \`area\` renders as a line through a display setting, so answer requests for a line chart with \`area\`.
- Use \`matrix\` for a grid of two groupings × one measure — above all "show <matrix question> as a matrix", a Likert grid of statements × scale points, or a cross-tab of two groupings the user asks to see as a grid, table or heatmap ("country × source as a table"). A plain "X by Y" with one grouping is still a bar chart. A matrix needs exactly two dimensions (rows first, then columns), exactly one measure, and no time granularity. For a matrix question use this recipe: filter \`${CUBE_NAME}.fieldGroupLabel\` with the question's text, dimensions \`["${CUBE_NAME}.fieldId", "${CUBE_NAME}.valueId"]\` (statements as rows, scale points as columns), and measure \`${CUBE_NAME}.count\`.
- Filters must use the exact operator strings from the schema.
- For human-readable text dimensions (\`${CUBE_NAME}.sourceName\`, \`${CUBE_NAME}.sourceType\`, \`${CUBE_NAME}.fieldLabel\`, \`${CUBE_NAME}.fieldGroupLabel\`, \`${CUBE_NAME}.valueText\`), prefer the \`contains\` operator over \`equals\` unless the user clearly wants an exact full-string match — \`equals\` is an exact match and the stored value may differ in casing or spacing from the user's phrasing.
- \`${CUBE_NAME}.sentiment\` stores exact machine tokens: very_negative, negative, neutral, positive, very_positive, mixed. Filter it with \`equals\`/\`notEquals\` using those exact lowercase tokens (e.g. "negative feedback" → sentiment equals ["negative", "very_negative"]).
- \`${CUBE_NAME}.valueBand\` stores exact machine tokens: promoter, passive, detractor (NPS) and satisfied, neutral, dissatisfied (CSAT). Filter it with \`equals\`/\`notEquals\` using those tokens (e.g. "detractor comments" → valueBand equals ["detractor"]).
- \`${CUBE_NAME}.emotions\` stores a comma-separated multi-label set from: joy, anger, sadness, fear, surprise, disgust. Filter a single emotion with \`contains\` and the exact lowercase token (e.g. "angry feedback" → emotions contains ["anger"]); never use \`equals\` on it.
- Response context lives on its own dimensions, not on the answer: "on mobile" → \`${CUBE_NAME}.metadataDevice\`, "in Germany" → \`${CUBE_NAME}.metadataCountry\`, "from the app" → \`${CUBE_NAME}.metadataSource\`, "completed" or "finished" → \`${CUBE_NAME}.metadataFinished\` equals true, "how long people took" → \`${CUBE_NAME}.metadataDurationSeconds\`. All of them are empty on records collected before that context was captured, so never add one as a filter unless the user asked for it.
- Generate a short, descriptive chart name (max 255 characters) that reflects the user's question.`;
}
