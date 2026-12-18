import {
  RESPONSE_SUBTOPIC_DIMENSION_ID,
  RESPONSE_TOPIC_DIMENSION_ID,
  isResponseTopicDimensionId,
} from "./topic-field-definitions";

/**
 * Which conditions on a response's topics can hold together in one query (ENG-6989).
 *
 * Response Topic and Response Subtopic read one fan-out join: a record meets each topic of its response as
 * a row of its own, and Cube checks a query's conditions against one such row at a time. One condition
 * means what it says: "Response topic equals Billing, Login" keeps the rows whose topic is either, so the
 * records of every response that mentions either. Two conditions with values, ANDed, must hold for the
 * same row. "Equals Payments" and "equals Login" ask one row to be both, and match nothing, where a reader
 * expects the responses that mention both.
 *
 * Two conditions on one field still mean what they say when the topics of one are all among the topics of
 * every other: the rows of that shortest list pass all of them, and a response mentions one of those
 * exactly when it mentions one of each list. A dashboard pick of Payments on a chart saved for Payments is
 * such a case. A topic and a subtopic condition read the same rows too, and mean what they say when every
 * subtopic sits under one of the topics: a response that mentions "Payments › Refunds" mentions Payments.
 * `set` and `notSet` never clash: a row passes or fails them together with any value. An `or` of `equals`
 * on one field, with or without its `notSet`, is one list: that is how a dashboard pick of several values,
 * "(No value)" among them, reaches the query, and a response with a topic has no row without one. Any
 * other `or` holding a topic condition clashes with every other condition.
 *
 * The validator refuses a query whose conditions clash, and a dashboard pick that would make a chart's
 * conditions clash leaves the chart unfilterable (`resolvePicksForDataset`), so a chart never shows
 * nothing silently because of it.
 */

type TTopicCondition = { field: string; values: readonly string[] };

type TTopicConditions = {
  /** The `equals` conditions with values on a response-topic field that must hold at once. */
  conditions: TTopicCondition[];
  /**
   * The conditions with values that cannot be compared with others, each counted once: an `or` group
   * holding one, or a condition with another operator. Each clashes with any other condition.
   */
  opaque: number;
  /** Whether conditions somewhere in the tree clash already. */
  clashes: boolean;
};

const NONE: TTopicConditions = { conditions: [], opaque: 0, clashes: false };

/** The list of `field`'s conditions that is within all the others, or `null` when none is. */
const innermostList = (conditions: readonly TTopicCondition[], field: string): readonly string[] | null => {
  const lists = conditions.filter((condition) => condition.field === field).map(({ values }) => values);
  // A list within every other is no longer than any of them.
  const shortest = lists.reduce((min, list) => (list.length < min.length ? list : min), lists[0]);
  return lists.every((list) => shortest.every((value) => list.includes(value))) ? shortest : null;
};

/**
 * Whether ANDed conditions mean what they say: there is at most one; or on each field the list of one is
 * within every other's, and every subtopic left sits under one of the topics left.
 */
const holdTogether = ({ conditions, opaque }: Omit<TTopicConditions, "clashes">): boolean => {
  if (conditions.length + opaque <= 1) return true;
  if (opaque > 0) return false;
  const fields = new Set(conditions.map(({ field }) => field));
  const topics = fields.has(RESPONSE_TOPIC_DIMENSION_ID)
    ? innermostList(conditions, RESPONSE_TOPIC_DIMENSION_ID)
    : [];
  const subtopics = fields.has(RESPONSE_SUBTOPIC_DIMENSION_ID)
    ? innermostList(conditions, RESPONSE_SUBTOPIC_DIMENSION_ID)
    : [];
  if (topics === null || subtopics === null) return false;
  if (topics.length === 0 || subtopics.length === 0) return true;
  // A subtopic value is "Topic › Subtopic".
  return subtopics.every((subtopic) => topics.some((topic) => subtopic.startsWith(`${topic} › `)));
};

/**
 * An `or` group as one condition: `equals` on one response-topic field, with or without its `notSet`.
 * `null` for any other group.
 */
const readOrAsList = (branches: readonly unknown[]): TTopicCondition | null => {
  let field: string | null = null;
  const values: string[] = [];
  for (const branch of branches) {
    if (typeof branch !== "object" || branch === null) return null;
    const { member, operator, values: branchValues } = branch as Record<string, unknown>;
    if (typeof member !== "string" || !isResponseTopicDimensionId(member)) return null;
    if (field !== null && member !== field) return null;
    field = member;
    if (operator === "notSet") continue;
    if (operator !== "equals" || !Array.isArray(branchValues) || branchValues.length === 0) return null;
    values.push(...branchValues.map(String));
  }
  return field !== null && values.length > 0 ? { field, values } : null;
};

const readRules = (rules: readonly unknown[]): TTopicConditions => {
  const parts = rules.map(readRule);
  const merged = {
    conditions: parts.flatMap((part) => part.conditions),
    opaque: parts.reduce((total, part) => total + part.opaque, 0),
  };
  return { ...merged, clashes: parts.some((part) => part.clashes) || !holdTogether(merged) };
};

/** One filter rule, read defensively: a stored query is JSON. */
const readRule = (rule: unknown): TTopicConditions => {
  if (typeof rule !== "object" || rule === null) return NONE;
  const { member, operator, values, and, or } = rule as Record<string, unknown>;
  if (Array.isArray(and)) return readRules(and);
  if (Array.isArray(or)) {
    const list = readOrAsList(or);
    if (list) return { conditions: [list], opaque: 0, clashes: false };
    const branches = or.map(readRule);
    const holdsOne = branches.some((branch) => branch.conditions.length > 0 || branch.opaque > 0);
    return { conditions: [], opaque: holdsOne ? 1 : 0, clashes: branches.some((branch) => branch.clashes) };
  }
  if (typeof member !== "string" || !isResponseTopicDimensionId(member)) return NONE;
  if (!Array.isArray(values) || values.length === 0) return NONE;
  if (operator !== "equals") return { conditions: [], opaque: 1, clashes: false };
  return { conditions: [{ field: member, values: values.map(String) }], opaque: 0, clashes: false };
};

/** Whether `filters`, ANDed as a query's are, hold response-topic conditions that clash. */
export const responseTopicConditionsClash = (filters: readonly unknown[] | undefined): boolean =>
  readRules(filters ?? []).clashes;

/** Whether ANDing `rule` onto `filters` makes their response-topic conditions clash where they did not. */
export const ruleAddsResponseTopicClash = (filters: readonly unknown[], rule: unknown): boolean =>
  !responseTopicConditionsClash(filters) && responseTopicConditionsClash([...filters, rule]);

/** Why a query whose response-topic conditions clash is refused. */
export const RESPONSE_TOPIC_CLASH_REASON =
  "Conditions on Response topic and Response subtopic hold for one topic of the response at a time, so two of them with different topics match nothing. To keep the responses that mention any of several topics, list them in one equals condition. Keeping only the responses that mention all of several topics is not supported.";
