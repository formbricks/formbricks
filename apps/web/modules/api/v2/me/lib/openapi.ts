import { ZodOpenApiOperationObject, ZodOpenApiPathsObject } from "zod-openapi";
import { ZMeResponse } from "@/modules/api/v2/me/types/me";
import { makePartialSchema, responseSchema } from "@/modules/api/v2/types/openapi-response";

export const getMeEndpoint: ZodOpenApiOperationObject = {
  operationId: "me",
  summary: "Me",
  description: "Fetches the workspaces and organizations associated with the API key.",
  tags: ["Me"],
  responses: {
    "200": {
      description: "API key information retrieved successfully.",
      content: {
        "application/json": {
          schema: responseSchema(makePartialSchema(ZMeResponse)),
        },
      },
    },
  },
};

export const mePaths: ZodOpenApiPathsObject = {
  "/me": {
    get: getMeEndpoint,
  },
};
