import { z } from "zod";
import { ZodOpenApiOperationObject } from "zod-openapi";
import {
  ZResponseIdSchema,
  ZResponseUpdateSchema,
} from "@/modules/api/v2/management/responses/[responseId]/types/responses";
import { ZResponseOutput } from "@/modules/api/v2/management/responses/types/responses";
import { makePartialSchema, responseSchema } from "@/modules/api/v2/types/openapi-response";

export const getResponseEndpoint: ZodOpenApiOperationObject = {
  operationId: "getResponse",
  summary: "Get a response",
  description: "Gets a response from the database.",
  requestParams: {
    path: z.object({
      id: ZResponseIdSchema,
    }),
  },
  tags: ["Management API - Responses"],
  responses: {
    "200": {
      description: "Response retrieved successfully.",
      content: {
        "application/json": {
          schema: responseSchema(makePartialSchema(ZResponseOutput)),
        },
      },
    },
  },
};

export const deleteResponseEndpoint: ZodOpenApiOperationObject = {
  operationId: "deleteResponse",
  summary: "Delete a response",
  description: "Deletes a response from the database.",
  tags: ["Management API - Responses"],
  requestParams: {
    path: z.object({
      id: ZResponseIdSchema,
    }),
  },
  responses: {
    "200": {
      description: "Response deleted successfully.",
      content: {
        "application/json": {
          schema: responseSchema(makePartialSchema(ZResponseOutput)),
        },
      },
    },
  },
};

export const updateResponseEndpoint: ZodOpenApiOperationObject = {
  operationId: "updateResponse",
  summary: "Update a response",
  description:
    "Updates a response in the database. This will trigger the response pipeline, including webhooks, integrations, follow-up emails (if the response is marked as finished), and other configured actions.",
  tags: ["Management API - Responses"],
  requestParams: {
    path: z.object({
      id: ZResponseIdSchema,
    }),
  },
  requestBody: {
    required: true,
    description: "The response fields to update",
    content: {
      "application/json": {
        schema: ZResponseUpdateSchema,
      },
    },
  },
  responses: {
    "200": {
      description: "Response updated successfully.",
      content: {
        "application/json": {
          schema: responseSchema(makePartialSchema(ZResponseOutput)),
        },
      },
    },
  },
};
