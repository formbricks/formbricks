import { ZodOpenApiOperationObject, ZodOpenApiPathsObject } from "zod-openapi";
import { ZWebhook, ZWebhookWithoutSecret } from "@formbricks/database/zod/webhooks";
import {
  deleteWebhookEndpoint,
  getWebhookEndpoint,
  updateWebhookEndpoint,
} from "@/modules/api/v2/management/webhooks/[webhookId]/lib/openapi";
import { ZGetWebhooksFilter, ZWebhookCreateInput } from "@/modules/api/v2/management/webhooks/types/webhooks";
import {
  makePartialSchema,
  responseSchema,
  responseWithMetaSchema,
} from "@/modules/api/v2/types/openapi-response";

export const getWebhooksEndpoint: ZodOpenApiOperationObject = {
  operationId: "getWebhooks",
  summary: "Get webhooks",
  description: "Gets webhooks from the database.",
  requestParams: {
    query: ZGetWebhooksFilter,
  },
  tags: ["Management API - Webhooks"],
  responses: {
    "200": {
      description: "Webhooks retrieved successfully.",
      content: {
        "application/json": {
          schema: responseWithMetaSchema(makePartialSchema(ZWebhookWithoutSecret)),
        },
      },
    },
  },
};

export const createWebhookEndpoint: ZodOpenApiOperationObject = {
  operationId: "createWebhook",
  summary: "Create a webhook",
  description: "Creates a webhook in the database.",
  tags: ["Management API - Webhooks"],
  requestBody: {
    required: true,
    description: "The webhook to create",
    content: {
      "application/json": {
        schema: ZWebhookCreateInput,
      },
    },
  },
  responses: {
    "201": {
      description: "Webhook created successfully.",
      content: {
        "application/json": {
          schema: responseSchema(makePartialSchema(ZWebhook)),
        },
      },
    },
  },
};

export const webhookPaths: ZodOpenApiPathsObject = {
  "/management/webhooks": {
    get: getWebhooksEndpoint,
    post: createWebhookEndpoint,
  },
  "/management/webhooks/{id}": {
    get: getWebhookEndpoint,
    put: updateWebhookEndpoint,
    delete: deleteWebhookEndpoint,
  },
};
