import { type NextRequest } from "next/server";
import { z } from "zod";
import {
  RequestBodyTimeoutError,
  RequestBodyTooLargeError,
  discardRequestBody,
  parseFormDataWithLimit,
  readRequestBytesWithLimit,
  requestBodyReadDeadlineMs,
} from "@/app/lib/api/request-body";
import { type TV3ParsedInput, type TV3Schema, type TV3Schemas } from "./api-wrapper-types";
import {
  type TArrayBudget,
  arrayBudgetInvalidParam,
  findArrayBudgetViolation,
  findRawArrayBudgetViolation,
} from "./array-budget";
import { BoundedInvalidParams, referenceDetailOf } from "./invalid-params";
import {
  type InvalidParam,
  isInvalidParamCode,
  problemBadRequest,
  problemPayloadTooLarge,
  problemUnsupportedMediaType,
} from "./response";

const jsonTextDecoder = new TextDecoder("utf-8", { fatal: true });

/** What the input-parsing steps need from the request beyond the request itself. */
type TV3ParseContext = {
  requestId: string;
  instance: string;
  bodyLimitBytes: number;
  arrayBudget: TArrayBudget;
  handlerReadsBody?: boolean;
  /** Aborts a body read that takes too long while the request holds a concurrency slot. */
  bodyReadSignal?: AbortSignal;
};

/** How many unknown keys a 400 will name before it stops enumerating them. */
const MAX_REPORTED_UNKNOWN_KEYS = 20;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Expand a strict object's single unrecognized-keys issue into one param per offending key.
 *
 * Zod reports every unknown key in ONE issue whose path points at the object rather than at any of
 * the keys, so left as-is a caller is told it sent something unsupported without being told what.
 * Bounded, because the key list is caller-controlled and both the response and the log line carry it.
 */
function expandUnrecognizedKeys(issue: z.core.$ZodIssue, fallbackName: string): InvalidParam[] {
  const prefix = issue.path.length > 0 ? `${issue.path.join(".")}.` : "";
  // Read defensively rather than through the `code` narrowing: `error.issues` is typed as the base
  // `$ZodIssue`, which does not discriminate on `code`, so `issue.keys` is not reachable through it
  // even though the runtime value carries it.
  const rawKeys = (issue as { keys?: unknown }).keys;
  const unknownKeys = Array.isArray(rawKeys) ? rawKeys.map(String) : [];

  if (unknownKeys.length === 0) {
    // An empty list would silently drop the issue, leaving a 400 with no `invalid_params` at all.
    return [{ name: fallbackName, reason: issue.message, code: "unsupported_field" }];
  }

  const named = unknownKeys.slice(0, MAX_REPORTED_UNKNOWN_KEYS);
  const params: InvalidParam[] = named.map((key) => ({
    name: `${prefix}${key}`,
    reason: `Unsupported field '${key}'`,
    code: "unsupported_field",
  }));

  if (unknownKeys.length > named.length) {
    params.push({
      name: prefix ? prefix.slice(0, -1) : fallbackName,
      reason: `${unknownKeys.length - named.length} further unsupported fields were not listed`,
      code: "unsupported_field",
    });
  }

  return params;
}

/**
 * Zod issues as `invalid_params`, with the unknown-key expansion the v3 400 contract needs.
 *
 * Exported because `POST /api/v3/responses/validate` reports problems *inside* its payload as a 200
 * body rather than a 400, and those params have to be the ones the real write would have produced —
 * a second formatter would let the dry run describe the same rejection differently.
 *
 * Bounded to `V3_INVALID_PARAMS_MAX` entries plus a summary: the issue list is caller-shaped (one per
 * offending array element, one per unknown key), so an unbounded list is a response amplifier.
 */
export function formatZodIssues(error: z.ZodError, fallbackName: string): InvalidParam[] {
  const invalidParams = new BoundedInvalidParams();

  for (const issue of error.issues) {
    if (issue.code === "unrecognized_keys") {
      // Pushed one by one so the cap counts keys, not issues; the expansion is itself bounded.
      for (const param of expandUnrecognizedKeys(issue, fallbackName)) {
        invalidParams.push(() => param);
      }
      continue;
    }

    invalidParams.push(() => {
      const params = "params" in issue && isPlainObject(issue.params) ? issue.params : {};
      const code = isInvalidParamCode(params.code) ? params.code : undefined;

      return {
        name: issue.path.length > 0 ? issue.path.join(".") : fallbackName,
        reason: issue.message,
        ...(code ? { code } : {}),
        ...referenceDetailOf(params),
      };
    });
  }

  return invalidParams.report(fallbackName, "request");
}

type TV3InputParseFailure = {
  ok: false;
  response: Response;
  detail: string;
  invalidParams: InvalidParam[];
};

function searchParamsToObject(searchParams: URLSearchParams): Record<string, string | string[]> {
  const query: Record<string, string | string[]> = {};

  for (const key of new Set(searchParams.keys())) {
    const values = searchParams.getAll(key);
    query[key] = values.length > 1 ? values : (values[0] ?? "");
  }

  return query;
}

function isPromiseLike<T>(value: unknown): value is Promise<T> {
  return typeof value === "object" && value !== null && "then" in value;
}

async function getRouteParams<TProps>(props: TProps): Promise<Record<string, unknown>> {
  if (!props || typeof props !== "object" || !("params" in props)) {
    return {};
  }

  const params = (props as { params?: unknown }).params;
  if (!params) {
    return {};
  }

  const resolvedParams = isPromiseLike<Record<string, unknown>>(params) ? await params : params;
  return typeof resolvedParams === "object" && resolvedParams !== null
    ? (resolvedParams as Record<string, unknown>)
    : {};
}

function invalidBodyFailure(
  invalidParams: InvalidParam[],
  requestId: string,
  instance: string
): TV3InputParseFailure {
  return {
    ok: false,
    detail: "Invalid request body",
    invalidParams,
    response: problemBadRequest(requestId, "Invalid request body", {
      instance,
      invalid_params: invalidParams,
    }),
  };
}

function bodyTimeoutFailure(
  requestId: string,
  instance: string,
  bodyLimitBytes: number
): TV3InputParseFailure {
  return invalidBodyFailure(
    [
      {
        name: "body",
        reason: `The request body was not received within ${Math.ceil(requestBodyReadDeadlineMs(bodyLimitBytes) / 1000)} seconds`,
      },
    ],
    requestId,
    instance
  );
}

function bodyTooLargeFailure(
  error: RequestBodyTooLargeError,
  requestId: string,
  instance: string
): TV3InputParseFailure {
  return {
    ok: false,
    detail: error.message,
    invalidParams: [],
    response: problemPayloadTooLarge(requestId, error.message, instance),
  };
}

/**
 * The array budget, checked before any schema sees the body: an oversized array would otherwise cost
 * one Zod issue per element (ENG-3384), and this covers arrays a schema types as `unknown` or
 * `z.record` too. `readV3JsonBody` already held the raw text to the same budget, so this walk is the
 * second line: it sees the parsed value, which drops a repeated key's earlier values.
 */
function arrayBudgetFailure(
  bodyData: unknown,
  { requestId, instance, arrayBudget }: TV3ParseContext
): TV3InputParseFailure | null {
  const violation = findArrayBudgetViolation(bodyData, arrayBudget);
  return violation
    ? invalidBodyFailure([arrayBudgetInvalidParam(violation, "body", arrayBudget)], requestId, instance)
    : null;
}

type TV3JsonBodyRead =
  | { kind: "parsed"; data: unknown }
  | { kind: "malformed" }
  | { kind: "refused"; failure: TV3InputParseFailure };

/**
 * Read the body within the byte limit and hold it to the array budget on its raw text, before
 * `JSON.parse` builds a single object. Parsing is where a hostile body costs memory — 15.5 MiB of
 * `[[[…]]]` is ~470 MB of arrays — so on a route that takes bodies that large the budget has to hold
 * before the parse, not after it (ENG-3653).
 */
async function readV3JsonBody(
  req: Request,
  { requestId, instance, bodyLimitBytes, arrayBudget, bodyReadSignal }: TV3ParseContext
): Promise<TV3JsonBodyRead> {
  let text: string;
  try {
    text = jsonTextDecoder.decode(await readRequestBytesWithLimit(req, bodyLimitBytes, bodyReadSignal));
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return { kind: "refused", failure: bodyTooLargeFailure(error, requestId, instance) };
    }
    return error instanceof RequestBodyTimeoutError
      ? { kind: "refused", failure: bodyTimeoutFailure(requestId, instance, bodyLimitBytes) }
      : { kind: "malformed" };
  }

  const violation = findRawArrayBudgetViolation(text, arrayBudget);
  if (violation) {
    return {
      kind: "refused",
      failure: invalidBodyFailure(
        [arrayBudgetInvalidParam(violation, "body", arrayBudget)],
        requestId,
        instance
      ),
    };
  }

  try {
    return { kind: "parsed", data: JSON.parse(text) as unknown };
  } catch {
    return { kind: "malformed" };
  }
}

/** The body step of `parseV3Input`: read within the byte limit, check the array budget, then parse. */
async function parseV3Body(
  req: NextRequest,
  schema: TV3Schema,
  context: TV3ParseContext
): Promise<{ ok: true; body: unknown } | TV3InputParseFailure> {
  const { requestId, instance } = context;
  const read = await readV3JsonBody(req, context);
  if (read.kind === "refused") {
    return read.failure;
  }
  if (read.kind === "malformed") {
    return invalidBodyFailure(
      [{ name: "body", reason: "Malformed JSON input, please check your request body" }],
      requestId,
      instance
    );
  }

  const bodyData = read.data;
  const budgetFailure = arrayBudgetFailure(bodyData, context);
  if (budgetFailure) {
    return budgetFailure;
  }

  const bodyResult = schema.safeParse(bodyData);
  if (!bodyResult.success) {
    return invalidBodyFailure(formatZodIssues(bodyResult.error, "body"), requestId, instance);
  }

  return { ok: true, body: bodyResult.data };
}

/**
 * The same byte limit and array budget for a route that declares no body schema but hands `req` to a
 * handler that reads it — the workflows family delegates its bodies to `packages/workflows`, whose
 * reader buffers the whole body before it measures it and answers 400 rather than 413. The checks run
 * on a clone so the handler's own stream stays intact; a body that is not JSON is left to the handler,
 * which owns that error. A refused body is never read again, so both branches of the clone are
 * cancelled: the source is cancelled only once both are, and a client may keep the body open (ENG-6948).
 */
async function preflightUndeclaredBody(
  req: NextRequest,
  context: TV3ParseContext
): Promise<TV3InputParseFailure | null> {
  if (req.method === "GET" || req.method === "HEAD" || req.body === null) {
    return null;
  }

  const clone = req.clone();
  const read = await readV3JsonBody(clone, context);
  if (read.kind === "malformed") {
    return null;
  }

  const failure = read.kind === "refused" ? read.failure : arrayBudgetFailure(read.data, context);
  if (failure) {
    // The clone's branch matters when Content-Length refused it unread; otherwise its read already
    // settled it.
    discardRequestBody(clone.body);
    discardRequestBody(req.body);
  }
  return failure;
}

const MULTIPART_FORM_DATA = "multipart/form-data";

/** The media type of a `Content-Type` header, without its parameters (the multipart boundary). */
const mediaTypeOf = (contentType: string | null): string =>
  (contentType ?? "").split(";")[0].trim().toLowerCase();

/**
 * The form step of `parseV3Input`, for a route that takes `multipart/form-data`: the media type first
 * (415), then the body read within the byte limit (413) and parsed (400), then the schema (400).
 *
 * The fields reach the schema by name, built with `Object.fromEntries` so a field called `__proto__`
 * stays an ordinary key. A repeated name is an array, which a schema expecting one value refuses.
 */
async function parseV3FormData(
  req: NextRequest,
  schema: TV3Schema,
  { requestId, instance, bodyLimitBytes, bodyReadSignal }: TV3ParseContext
): Promise<{ ok: true; formData: unknown } | TV3InputParseFailure> {
  if (mediaTypeOf(req.headers.get("content-type")) !== MULTIPART_FORM_DATA) {
    const detail = `The request body must be ${MULTIPART_FORM_DATA}`;
    return {
      ok: false,
      detail,
      invalidParams: [],
      response: problemUnsupportedMediaType(requestId, detail, {
        instance,
        acceptPost: MULTIPART_FORM_DATA,
      }),
    };
  }

  let form: FormData;
  try {
    form = await parseFormDataWithLimit(req, bodyLimitBytes, bodyReadSignal);
  } catch (error) {
    if (error instanceof RequestBodyTooLargeError) {
      return bodyTooLargeFailure(error, requestId, instance);
    }
    if (error instanceof RequestBodyTimeoutError) {
      return bodyTimeoutFailure(requestId, instance, bodyLimitBytes);
    }
    return invalidBodyFailure(
      [{ name: "body", reason: `Malformed ${MULTIPART_FORM_DATA} body` }],
      requestId,
      instance
    );
  }

  const fields = Object.fromEntries(
    [...new Set(form.keys())].map((name) => {
      const values = form.getAll(name);
      return [name, values.length === 1 ? values[0] : values];
    })
  );
  const result = schema.safeParse(fields);
  if (!result.success) {
    return invalidBodyFailure(formatZodIssues(result.error, "body"), requestId, instance);
  }

  return { ok: true, formData: result.data };
}

export async function parseV3Input<S extends TV3Schemas | undefined, TProps>(
  req: NextRequest,
  props: TProps,
  schemas: S | undefined,
  context: TV3ParseContext
): Promise<{ ok: true; parsedInput: TV3ParsedInput<S> } | TV3InputParseFailure> {
  const { requestId, instance } = context;
  const parsedInput = {} as TV3ParsedInput<S>;

  if (schemas?.formData) {
    const formResult = await parseV3FormData(req, schemas.formData, context);
    if (!formResult.ok) {
      return formResult;
    }

    parsedInput.formData = formResult.formData;
  } else if (schemas?.body) {
    const bodyResult = await parseV3Body(req, schemas.body, context);
    if (!bodyResult.ok) {
      return bodyResult;
    }

    parsedInput.body = bodyResult.body;
  } else if (!context.handlerReadsBody) {
    const preflightFailure = await preflightUndeclaredBody(req, context);
    if (preflightFailure) {
      return preflightFailure;
    }
  }

  if (schemas?.query) {
    const queryResult = schemas.query.safeParse(searchParamsToObject(req.nextUrl.searchParams));
    if (!queryResult.success) {
      const invalidParams = formatZodIssues(queryResult.error, "query");
      return {
        ok: false,
        detail: "Invalid query parameters",
        invalidParams,
        response: problemBadRequest(requestId, "Invalid query parameters", {
          instance,
          invalid_params: invalidParams,
        }),
      };
    }

    parsedInput.query = queryResult.data;
  }

  if (schemas?.params) {
    const paramsResult = schemas.params.safeParse(await getRouteParams(props));
    if (!paramsResult.success) {
      const invalidParams = formatZodIssues(paramsResult.error, "params");
      return {
        ok: false,
        detail: "Invalid route parameters",
        invalidParams,
        response: problemBadRequest(requestId, "Invalid route parameters", {
          instance,
          invalid_params: invalidParams,
        }),
      };
    }

    parsedInput.params = paramsResult.data;
  }

  return { ok: true, parsedInput };
}
