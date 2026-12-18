import { WORKFLOW_RENDER_LIMITS } from "../types/limits";
import type { TWorkflowRunContext } from "./context";
import { WORKFLOW_VARIABLE_PATH_PATTERN_SOURCE, resolveWorkflowVariable } from "./paths";

/**
 * Inserting Variables into a step's text (ADR 0045). Text fields reuse the recall token
 * `#recall:<path>/fallback:<text>#`; only tokens whose id is a Variable path are handled here, so a
 * token holding a bare question id keeps meaning a survey answer and is left for survey recall.
 *
 * How a value goes in depends on where (ENG-7165):
 * - query parameter value → URL-encoded (`buildWorkflowQueryString`);
 * - header value → line breaks stripped (`renderWorkflowHeaderValue`);
 * - JSON body → a token that is the whole string value keeps its type, inside a string it is text
 *   that JSON escaping covers (`renderWorkflowJsonBody`);
 * - email body → HTML-escaped, a Create invite link as a link (`renderWorkflowEmailBody`, email-body.ts).
 * - HTTP request URL path → one encoded path segment per value (`renderWorkflowUrlPath`, ADR 0053);
 *   the URL's origin takes none.
 * A missing value uses the fallback, else `null` in JSON and empty text elsewhere.
 */

export class WorkflowTemplateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkflowTemplateError";
  }
}

const RECALL_PREFIX = "#recall:";
// Sticky: matched at each `#recall:` the scan finds. Only the path and the fallback marker; the
// fallback text runs to the next `#`, found with indexOf so a long run of open tokens stays linear.
const PATH_TOKEN_HEAD = new RegExp(`#recall:(${WORKFLOW_VARIABLE_PATH_PATTERN_SOURCE})/fallback:`, "y");

export interface TPathToken {
  start: number;
  end: number;
  path: string;
  /** Fallback text as survey recall reads it (`nbsp` is how the editor stores a space). */
  fallback: string;
  /** Fallback exactly as written in the token. */
  rawFallback: string;
}

/** Every complete Variable-path recall token in `text`, in order. An unclosed token ends the scan. */
export const findWorkflowRecallTokens = (text: string): TPathToken[] => {
  const tokens: TPathToken[] = [];
  let searchFrom = 0;

  for (;;) {
    const start = text.indexOf(RECALL_PREFIX, searchFrom);
    if (start === -1) break;

    PATH_TOKEN_HEAD.lastIndex = start;
    const head = PATH_TOKEN_HEAD.exec(text);
    if (!head) {
      searchFrom = start + RECALL_PREFIX.length;
      continue;
    }

    const fallbackStart = PATH_TOKEN_HEAD.lastIndex;
    const close = text.indexOf("#", fallbackStart);
    if (close === -1) break;

    tokens.push({
      start,
      end: close + 1,
      path: head[1],
      fallback: text.slice(fallbackStart, close).replaceAll("nbsp", " "),
      rawFallback: text.slice(fallbackStart, close),
    });
    searchFrom = close + 1;
  }

  return tokens;
};

/** `text` with each complete Variable-path recall token replaced by what `replace` returns for it. */
export const replaceWorkflowRecallTokens = (text: string, replace: (token: TPathToken) => string): string => {
  const tokens = findWorkflowRecallTokens(text);
  if (tokens.length === 0) return text;

  let result = "";
  let copiedUpTo = 0;
  for (const token of tokens) {
    result += text.slice(copiedUpTo, token.start) + replace(token);
    copiedUpTo = token.end;
  }
  return result + text.slice(copiedUpTo);
};

/** A value as text: survey list answers joined with ", " as recall does, objects as JSON. */
const valueToText = (value: unknown): string => {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.filter((item) => item !== null && item !== "").join(", ");
  if (typeof value === "object" && value !== null) return JSON.stringify(value);
  return String(value);
};

/**
 * What `escapeWorkflowHtml` writes for each character it escapes. `#` and `:` too (ENG-7941): an email
 * body goes through survey recall after its Variables are filled in, and a recall tag
 * (`#recall:<id>/fallback:<x>#`) needs both, so a value that spelled one, such as a step's output an
 * endpoint reflected, would be read as a tag for another field of the response. Every entity is named,
 * so an escaped value holds no `#` or `:` at all: it can't open a tag, nor finish one the author's own
 * `#` started. The email's cleaner decodes them, so the email still shows `#` and `:`.
 */
const HTML_ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
  "#": "&num;",
  ":": "&colon;",
};
/** Escapes text for HTML content or a double-quoted attribute value, so survey recall reads it as text. */
export const escapeWorkflowHtml = (value: string): string =>
  value.replaceAll(/[&<>"'#:]/g, (char) => HTML_ENTITIES[char]);

/** Ends a value an email's budget cut short, and stands in for every value after it. */
export const WORKFLOW_TRUNCATION_MARKER = "…";

const LONGEST_HTML_ENTITY_LENGTH = Math.max(...Object.values(HTML_ENTITIES).map((entity) => entity.length));

/**
 * `value` cut to at most `maxLength` characters without splitting a surrogate pair, nor an HTML entity
 * when `html` says the value was escaped (plain text keeps a `&` near the cut).
 */
const cutInsertedValue = (value: string, maxLength: number, html: boolean): string => {
  let cut = value.slice(0, maxLength);
  // A cut ending on the first half of a surrogate pair drops that half.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  if (!html) return cut;
  // Only the tail can hold a cut entity: none escapeWorkflowHtml writes is longer than the longest.
  const entityStart = cut.lastIndexOf("&");
  if (
    entityStart !== -1 &&
    entityStart > cut.length - LONGEST_HTML_ENTITY_LENGTH &&
    !cut.includes(";", entityStart)
  ) {
    cut = cut.slice(0, entityStart);
  }
  return cut;
};

/**
 * What is left of the characters Variables may fill into one step (`WORKFLOW_RENDER_LIMITS`, ENG-7940).
 * One budget is shared by every field of a step, so the cap holds however many fields and tokens it has.
 */
export interface TWorkflowInsertBudget {
  /** `value`, or its first characters past what is left: enough to tell, once escaped, that it is over. */
  bound: (value: string) => string;
  /** `value` when it fits what is left, spending its length; past the budget, cut or refused by kind. */
  take: (value: string) => string;
  /** Whether `value` fits what is left whole, spending nothing. */
  fits: (value: string) => boolean;
  /** Whether a value was cut or left out; a payload budget refuses instead, so it never cuts. */
  isTruncated: () => boolean;
  /** Records a value left out whole (a link that doesn't fit) without spending what is left. */
  noteLeftOut: () => void;
}

/** For data sent to another system: a value past the budget fails the step with an error naming the limit. */
export const createWorkflowPayloadBudget = (
  limit: number = WORKFLOW_RENDER_LIMITS.maxInsertedPayloadLength
): TWorkflowInsertBudget => {
  let remaining = limit;
  return {
    bound: (value) => (value.length > remaining ? value.slice(0, remaining + 1) : value),
    take: (value) => {
      if (value.length > remaining) {
        throw new WorkflowTemplateError(
          `Variables can fill in at most ${limit.toString()} characters in one step; this run's values are longer`
        );
      }
      remaining -= value.length;
      return value;
    },
    fits: (value) => value.length <= remaining,
    isTruncated: () => false,
    noteLeftOut: () => undefined,
  };
};

/**
 * For text a person reads: a value past the budget is cut short with the marker, and later ones become it.
 * `html`: the values are HTML-escaped, so a cut never splits an entity.
 */
export const createWorkflowTextBudget = (
  limit: number = WORKFLOW_RENDER_LIMITS.maxInsertedTextLength,
  { html = false }: Readonly<{ html?: boolean }> = {}
): TWorkflowInsertBudget => {
  let remaining = limit;
  let truncated = false;
  return {
    bound: (value) => (value.length > remaining ? value.slice(0, remaining + 1) : value),
    take: (value) => {
      if (value.length <= remaining) {
        remaining -= value.length;
        return value;
      }
      truncated = true;
      const cut = cutInsertedValue(value, remaining, html);
      remaining = 0;
      return `${cut}${WORKFLOW_TRUNCATION_MARKER}`;
    },
    fits: (value) => value.length <= remaining,
    isTruncated: () => truncated,
    noteLeftOut: () => {
      truncated = true;
    },
  };
};

/**
 * A token's value as text, or its fallback when the run has no value there. Each value is turned into
 * text once per render however many tokens name it, so a long object a template repeats is not
 * serialized again for every token (ENG-7940).
 */
export const createWorkflowTokenTextReader = (
  context: TWorkflowRunContext,
  prepare: (text: string) => string = (text) => text
): ((token: TPathToken) => string) => {
  const texts = new Map<string, string | null>();
  return (token) => {
    let text = texts.get(token.path);
    if (text === undefined) {
      const resolved = resolveWorkflowVariable(context, token.path);
      text = resolved.found ? prepare(valueToText(resolved.value)) : null;
      texts.set(token.path, text);
    }
    return text ?? prepare(token.fallback);
  };
};

/**
 * Plain text insertion; bare-id survey recall tokens are left as written. Pass the step's budget when
 * the step fills in more than this one field. `prepare` changes each value once, before the budget
 * counts it.
 */
export const renderWorkflowText = (
  template: string,
  context: TWorkflowRunContext,
  budget: TWorkflowInsertBudget = createWorkflowPayloadBudget(),
  prepare?: (text: string) => string
): string => {
  const readTokenText = createWorkflowTokenTextReader(context, prepare);
  return replaceWorkflowRecallTokens(template, (token) => budget.take(readTokenText(token)));
};

/** `name=value&…` with every name and value (inserted Variables included) URL-encoded once. */
export const buildWorkflowQueryString = (
  parameters: readonly { name: string; value: string }[],
  context: TWorkflowRunContext,
  budget: TWorkflowInsertBudget = createWorkflowPayloadBudget()
): string =>
  parameters
    .map(
      ({ name, value }) =>
        `${encodeURIComponent(name)}=${encodeURIComponent(renderWorkflowText(value, context, budget))}`
    )
    .join("&");

const LINE_BREAKS = /[\r\n\u2028\u2029]/g;
const stripLineBreaks = (text: string): string => text.replaceAll(LINE_BREAKS, "");
// eslint-disable-next-line no-control-regex -- matching control characters is the point: they are stripped
const SUBJECT_UNSAFE = /[\x00-\x1f\x7f\u2028\u2029]/g;
const stripSubjectUnsafe = (text: string): string => text.replaceAll(SUBJECT_UNSAFE, "");

/** A header value with line breaks stripped, so an inserted value can't start another header. */
export const renderWorkflowHeaderValue = (
  template: string,
  context: TWorkflowRunContext,
  budget: TWorkflowInsertBudget = createWorkflowPayloadBudget()
): string => stripLineBreaks(renderWorkflowText(template, context, budget));

/**
 * An email subject: Variables filled in as plain text, line breaks stripped so the subject stays one
 * header line, and cut at `maxLength` (RFC 5322's 998), since a filled-in value can make it longer. The
 * Variables are cut at the same length as they go in, so the subject is never built past that length.
 * Line breaks and other control characters leave each value before the budget counts it, so they never
 * take the subject's room; that costs one pass over each value, once per path.
 */
export const renderWorkflowSubject = (
  template: string,
  context: TWorkflowRunContext,
  maxLength: number
): string =>
  stripSubjectUnsafe(
    renderWorkflowText(template, context, createWorkflowTextBudget(maxLength), stripSubjectUnsafe)
  ).slice(0, maxLength);

/**
 * Text whose whole value is one Variable keeps the Variable's type (a missing one becomes the fallback
 * text, else `null`); any other text is filled in as text. A JSON body's strings and a Create invite
 * step's Embedded Data values both go in this way.
 */
export const renderWorkflowTypedText = (
  value: string,
  context: TWorkflowRunContext,
  budget: TWorkflowInsertBudget = createWorkflowPayloadBudget()
): unknown => {
  const tokens = findWorkflowRecallTokens(value);
  const [only] = tokens;
  if (tokens.length === 1 && only.start === 0 && only.end === value.length) {
    const resolved = resolveWorkflowVariable(context, only.path);
    if (!resolved.found) return only.fallback === "" ? null : budget.take(only.fallback);
    // A typed value costs what it serializes to; one the budget cut goes in as the cut text.
    // Run data is JSON, so only an undefined value has no serialized form.
    let asText = "";
    if (typeof resolved.value === "string") asText = resolved.value;
    else if (resolved.value !== undefined) asText = JSON.stringify(resolved.value);
    const taken = budget.take(asText);
    return taken === asText ? resolved.value : taken;
  }
  return renderWorkflowText(value, context, budget);
};

const renderJsonValue = (
  value: unknown,
  context: TWorkflowRunContext,
  budget: TWorkflowInsertBudget
): unknown => {
  if (typeof value === "string") return renderWorkflowTypedText(value, context, budget);
  if (Array.isArray(value)) return value.map((item) => renderJsonValue(item, context, budget));
  if (typeof value === "object" && value !== null) {
    // Keys are copied as written; only values take Variables.
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, renderJsonValue(item, context, budget)])
    );
  }
  return value;
};

/**
 * Fills a JSON body template. Tokens go inside JSON strings: a string that is exactly one token
 * becomes the Variable's value with its type (a missing one becomes the fallback text, else `null`);
 * a token inside a longer string is inserted as text, which `JSON.stringify` escapes. A template
 * that is not valid JSON is refused rather than patched.
 */
export const renderWorkflowJsonBody = (
  template: string,
  context: TWorkflowRunContext,
  budget: TWorkflowInsertBudget = createWorkflowPayloadBudget()
): string => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(template);
  } catch {
    throw new WorkflowTemplateError("The JSON body template is not valid JSON");
  }
  return JSON.stringify(renderJsonValue(parsed, context, budget));
};
