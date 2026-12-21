import { z } from "zod";
import { ZodOpenApiOperationObject, ZodOpenApiPathsObject } from "zod-openapi";
import { ZContactBulkUploadRequest } from "@/modules/ee/contacts/types/contact-api-requests";

const bulkContactEndpoint: ZodOpenApiOperationObject = {
  operationId: "uploadBulkContacts",
  summary: "Upload Bulk Contacts",
  description:
    "Uploads contacts in bulk. This endpoint expects the bulk request shape: `contacts` must be an array, and each contact item must contain an `attributes` array of `{ attributeKey, value }` objects. Unlike `POST /management/contacts`, this endpoint does not accept a top-level `attributes` object. Each contact must include the matching key of the workspace's contact directory in its `attributes` array: a valid `email`, or `userId` for a directory matched by user ID. A contact that matches several existing contacts updates the one with its `userId`, otherwise the oldest. A workspace with no contact directory gets 403.",
  requestBody: {
    required: true,
    description:
      "The contacts to upload. Use the full nested bulk body shown in the example or cURL snippet: `{ workspaceId, contacts: [{ attributes: [{ attributeKey: { key, name }, value }] }] }`. Each contact must include the directory's matching key (`email` or `userId`) inside its `attributes` array.",
    content: {
      "application/json": {
        schema: ZContactBulkUploadRequest,
        example: {
          workspaceId: "cm01h2xce9q8p3w4x5y6z7a8b9c0",
          contacts: [
            {
              attributes: [
                {
                  attributeKey: {
                    key: "email",
                    name: "Email Address",
                  },
                  value: "john.doe@example.com",
                },
                {
                  attributeKey: {
                    key: "firstName",
                    name: "First Name",
                  },
                  value: "John",
                },
                {
                  attributeKey: {
                    key: "lastName",
                    name: "Last Name",
                  },
                  value: "Doe",
                },
              ],
            },
            {
              attributes: [
                {
                  attributeKey: {
                    key: "email",
                    name: "Email Address",
                  },
                  value: "jane.smith@example.com",
                },
                {
                  attributeKey: {
                    key: "firstName",
                    name: "First Name",
                  },
                  value: "Jane",
                },
                {
                  attributeKey: {
                    key: "lastName",
                    name: "Last Name",
                  },
                  value: "Smith",
                },
              ],
            },
          ],
        },
      },
    },
  },
  tags: ["Management API - Contacts"],
  responses: {
    "200": {
      description: "Contacts uploaded successfully.",
      content: {
        "application/json": {
          schema: z.object({
            data: z.object({
              status: z.string(),
              message: z.string(),
            }),
          }),
        },
      },
    },
    "207": {
      description: "Contacts uploaded partially successfully.",
      content: {
        "application/json": {
          schema: z.object({
            data: z.object({
              status: z.string(),
              message: z.string(),
              meta: z.object({
                skippedContacts: z.array(
                  z.object({
                    index: z.number(),
                    userId: z.string().optional(),
                  })
                ),
              }),
            }),
          }),
        },
      },
    },
  },
};

export const bulkContactPaths: ZodOpenApiPathsObject = {
  "/management/contacts/bulk": {
    put: bulkContactEndpoint,
  },
};
