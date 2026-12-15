import { z } from "zod";
import { ZodOpenApiOperationObject, ZodOpenApiPathsObject } from "zod-openapi";
import { ZResponse } from "@formbricks/database/zod/responses";
import { RESPONSE_COUNT_CAP_LABEL, ZResponseCountRelation } from "@/lib/response/count-cap";
import {
  deleteResponseEndpoint,
  getResponseEndpoint,
  updateResponseEndpoint,
} from "@/modules/api/v2/management/responses/[responseId]/lib/openapi";
import { ZGetResponsesFilter, ZResponseInput } from "@/modules/api/v2/management/responses/types/responses";
import {
  makePartialSchema,
  responseSchema,
  responseWithMetaSchema,
} from "@/modules/api/v2/types/openapi-response";

export const getResponsesEndpoint: ZodOpenApiOperationObject = {
  operationId: "getResponses",
  summary: "Get responses",
  description: `Gets responses from the database, ordered by \`sortBy\` and then by \`id\` in the same direction, so pages never overlap when timestamps tie.

By default \`meta.total\` counts the responses the filter matches below ${RESPONSE_COUNT_CAP_LABEL} exactly (\`meta.totalRelation\` is \`eq\`). At ${RESPONSE_COUNT_CAP_LABEL} or more it reports ${RESPONSE_COUNT_CAP_LABEL} and \`meta.totalRelation\` is \`gte\`. Pass \`precision=exact\` with \`surveyId\` or \`contactId\` to count every match; that always reports \`eq\`. To read every page, keep increasing \`skip\` until a page returns fewer than \`limit\` responses rather than stopping at \`meta.total\`.`,
  requestParams: {
    query: ZGetResponsesFilter,
  },
  tags: ["Management API - Responses"],
  responses: {
    "200": {
      description: "Responses retrieved successfully.",
      content: {
        "application/json": {
          schema: responseWithMetaSchema(makePartialSchema(ZResponse), {
            total: z
              .number()
              .describe(
                `Responses matching the filter. With \`precision=capped\` (the default), counted up to ${RESPONSE_COUNT_CAP_LABEL} and a lower bound when \`totalRelation\` is \`gte\`; with \`precision=exact\`, every match.`
              ),
            totalRelation: ZResponseCountRelation.describe(
              `\`eq\` when \`total\` is exact, \`gte\` when the count stopped at ${RESPONSE_COUNT_CAP_LABEL}.`
            ),
          }),
        },
      },
    },
  },
};

export const createResponseEndpoint: ZodOpenApiOperationObject = {
  operationId: "createResponse",
  summary: "Create a response",
  description:
    "Creates a response in the database. This will trigger the response pipeline, including webhooks, integrations, follow-up emails, and other configured actions.",
  tags: ["Management API - Responses"],
  requestBody: {
    required: true,
    description: "The response to create",
    content: {
      "application/json": {
        schema: ZResponseInput,
      },
    },
  },
  responses: {
    "201": {
      description: "Response created successfully.",
      content: {
        "application/json": {
          schema: responseSchema(makePartialSchema(ZResponse)),
        },
      },
    },
  },
};

export const responsePaths: ZodOpenApiPathsObject = {
  "/management/responses": {
    get: getResponsesEndpoint,
    post: createResponseEndpoint,
  },
  "/management/responses/{id}": {
    get: getResponseEndpoint,
    put: updateResponseEndpoint,
    delete: deleteResponseEndpoint,
  },
};
