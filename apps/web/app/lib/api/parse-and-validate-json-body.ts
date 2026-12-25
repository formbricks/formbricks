import { z } from "zod";
import { RequestBodyTooLargeError, parseJsonBodyWithLimit } from "@/app/lib/api/request-body";
import { responses } from "@/app/lib/api/response";
import { transformErrorToDetails } from "@/app/lib/api/validator";
import { type TLoggableError, loggableError } from "@/lib/utils/loggable-error";

type TJsonBodyValidationIssue = "invalid_json" | "invalid_body" | "payload_too_large";

type TJsonBodyValidationError = {
  details: Record<string, string> | { error: string };
  issue: TJsonBodyValidationIssue;
  logError?: TLoggableError;
  response: Response;
};

type TJsonBodyValidationSuccess<TData> = {
  data: TData;
};

export type TParseAndValidateJsonBodyResult<TData> =
  | TJsonBodyValidationError
  | TJsonBodyValidationSuccess<TData>;

type TParseAndValidateJsonBodyOptions<TSchema extends z.ZodType> = {
  request: Request;
  schema: TSchema;
  buildInput?: (jsonInput: unknown) => unknown;
  malformedJsonMessage?: string;
  validationMessage?: string;
  /** The largest body read, in bytes; `DEFAULT_REQUEST_BODY_LIMIT_BYTES` when left out. */
  limitBytes?: number;
};

const DEFAULT_MALFORMED_JSON_MESSAGE = "Malformed JSON input, please check your request body";
const DEFAULT_VALIDATION_MESSAGE = "Fields are missing or incorrectly formatted";

const getErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : "Unknown error occurred";

export const parseAndValidateJsonBody = async <TSchema extends z.ZodType>({
  request,
  schema,
  buildInput,
  malformedJsonMessage = DEFAULT_MALFORMED_JSON_MESSAGE,
  validationMessage = DEFAULT_VALIDATION_MESSAGE,
  limitBytes,
}: TParseAndValidateJsonBodyOptions<TSchema>): Promise<
  TParseAndValidateJsonBodyResult<z.output<TSchema>>
> => {
  let jsonInput: unknown;

  try {
    jsonInput = await parseJsonBodyWithLimit(request, limitBytes);
  } catch (error) {
    const details = { error: getErrorMessage(error) };

    if (error instanceof RequestBodyTooLargeError) {
      return {
        details,
        issue: "payload_too_large",
        logError: loggableError(error),
        response: responses.payloadTooLargeResponse("Payload Too Large", details, true),
      };
    }

    return {
      details,
      issue: "invalid_json",
      logError: loggableError(error),
      response: responses.badRequestResponse(malformedJsonMessage, details, true),
    };
  }

  const inputValidation = schema.safeParse(buildInput ? buildInput(jsonInput) : jsonInput);

  if (!inputValidation.success) {
    const details = transformErrorToDetails(inputValidation.error);

    return {
      details,
      issue: "invalid_body",
      response: responses.badRequestResponse(validationMessage, details, true),
    };
  }

  return { data: inputValidation.data };
};
