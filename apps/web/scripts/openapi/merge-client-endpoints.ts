import * as fs from "node:fs";
import * as yaml from "yaml";

// Define the v1 (now v2) client endpoints to be merged
const v1ClientEndpoints = {
  "/client/{workspaceId}/responses/{responseId}": {
    put: {
      security: [],
      description:
        "Update an existing response for example when you want to mark a response as finished or you want to change an existing response's value. Note - Environments are deprecated. Use Workspace/workspaceId terminology.",
      parameters: [
        {
          in: "path",
          name: "workspaceId",
          required: true,
          schema: { type: "string" },
          description: "The ID of the Workspace. Deprecated alias `environmentId`.",
        },
        {
          in: "path",
          name: "responseId",
          required: true,
          schema: { type: "string" },
        },
      ],
      requestBody: {
        content: {
          "application/json": {
            schema: {
              example: {
                data: { tcgls0063n8ri7dtrbnepcmz: "Who? Who? Who?" },
                finished: true,
              },
              type: "object",
            },
          },
        },
      },
      responses: {
        "200": {
          content: {
            "application/json": {
              example: { data: {} },
              schema: { type: "object" },
            },
          },
          description: "OK",
        },
        "404": {
          content: {
            "application/json": {
              example: {
                code: "not_found",
                details: { resource_type: "Response" },
                message: "Response not found",
              },
              schema: { type: "object" },
            },
          },
          description: "Not Found",
        },
      },
      summary: "Update Response",
      tags: ["Client API - Response"],
      servers: [
        {
          url: "https://app.formbricks.com/api/v2",
          description: "Formbricks Client",
        },
      ],
    },
  },
  "/client/{workspaceId}/responses": {
    post: {
      security: [],
      description:
        "Create a response for a survey and its fields with the user's responses. The userId & meta here is optional. Note - Environments are deprecated. Use Workspace/workspaceId terminology.",
      parameters: [
        {
          in: "path",
          name: "workspaceId",
          required: true,
          schema: { type: "string" },
          description: "The ID of the Workspace. Deprecated alias `environmentId`.",
        },
      ],
      requestBody: {
        content: {
          "application/json": {
            schema: { example: { surveyId: "survey123", responses: {} }, type: "object" },
          },
        },
      },
      responses: {
        "201": {
          content: {
            "application/json": {
              example: { responseId: "response123" },
              schema: { type: "object" },
            },
          },
          description: "Created",
        },
      },
      summary: "Create Response",
      tags: ["Client API - Response"],
      servers: [
        {
          url: "https://app.formbricks.com/api/v2",
          description: "Formbricks Client",
        },
      ],
    },
  },
  "/client/{workspaceId}/displays": {
    post: {
      security: [],
      description:
        "Create a new display for a valid survey ID. If a userId is passed, the display is linked to the user. Note - Environments are deprecated. Use Workspace/workspaceId terminology.",
      parameters: [
        {
          in: "path",
          name: "workspaceId",
          required: true,
          schema: { type: "string" },
          description: "The ID of the Workspace. Deprecated alias `environmentId`.",
        },
      ],
      requestBody: {
        content: {
          "application/json": {
            schema: { example: { surveyId: "survey123", userId: "user123" }, type: "object" },
          },
        },
      },
      responses: {
        "201": {
          content: {
            "application/json": {
              example: { displayId: "display123" },
              schema: { type: "object" },
            },
          },
          description: "Created",
        },
      },
      summary: "Create Display",
      tags: ["Client API - Display"],
      servers: [
        {
          url: "https://app.formbricks.com/api/v2",
          description: "Formbricks Client",
        },
      ],
    },
  },
  "/client/{workspaceId}/environment": {
    get: {
      security: [],
      description:
        "Retrieves the Workspace state to be used in Formbricks SDKs. Note - Environments are deprecated. Use Workspace/workspaceId terminology. **Cache Behavior**: This endpoint uses server-side caching with a **5-minute TTL (Time To Live)**. Any changes to surveys, action classes, Workspace settings, or other Workspace data will take up to 5 minutes to reflect in the API response. This caching is implemented to improve performance for high-frequency SDK requests.",
      parameters: [
        {
          in: "path",
          name: "workspaceId",
          required: true,
          schema: { type: "string" },
          description: "The ID of the Workspace. Deprecated alias `environmentId`.",
        },
      ],
      responses: {
        "200": {
          content: {
            "application/json": {
              example: {
                data: {
                  data: { surveys: [], actionClasses: [], workspace: { id: "ws123" } },
                  expiresAt: "2026-01-01T01:00:00.000Z",
                  serverTime: "2026-01-01T00:00:00.000Z",
                },
              },
              schema: { type: "object" },
            },
          },
          description: "OK",
        },
      },
      summary: "Get Workspace State",
      tags: ["Client API - Workspace"],
      servers: [
        {
          url: "https://app.formbricks.com/api/v2",
          description: "Formbricks Client",
        },
      ],
    },
  },
  "/client/{workspaceId}/targeting": {
    get: {
      security: [],
      description:
        "Retrieves the Targeting list SDK Core reads in place of the environment state: up to 250 live app surveys, newest first, with only what decides whether one shows (triggers, display rules, segment, languages) and no content. Cached for 60 seconds on the server and at the CDN.",
      parameters: [
        {
          in: "path",
          name: "workspaceId",
          required: true,
          schema: { type: "string" },
          description: "The ID of the Workspace. Deprecated alias `environmentId`.",
        },
      ],
      responses: {
        "200": {
          content: {
            "application/json": {
              example: {
                data: {
                  data: { surveys: [{ id: "survey123" }], actionClasses: [], workspace: { id: "ws123" } },
                  expiresAt: "2026-01-01T01:00:00.000Z",
                  serverTime: "2026-01-01T00:00:00.000Z",
                },
              },
              schema: { type: "object" },
            },
          },
          description: "OK",
        },
        "404": { description: "Not Found - The Workspace does not exist." },
      },
      summary: "Get Targeting List",
      tags: ["Client API - Workspace"],
      servers: [
        {
          url: "https://app.formbricks.com/api/v2",
          description: "Formbricks Client",
        },
      ],
    },
  },
  "/client/{workspaceId}/surveys/{surveyId}": {
    get: {
      security: [],
      description:
        "Retrieves one live app survey, as the environment state carries it, for SDK Core to show after it passed the Targeting list. Cached for 60 seconds on the server and at the CDN.",
      parameters: [
        {
          in: "path",
          name: "workspaceId",
          required: true,
          schema: { type: "string" },
          description: "The ID of the Workspace. Deprecated alias `environmentId`.",
        },
        {
          in: "path",
          name: "surveyId",
          required: true,
          schema: { type: "string" },
          description: "The ID of the survey.",
        },
      ],
      responses: {
        "200": {
          content: {
            "application/json": {
              example: { data: { id: "survey123", type: "app", status: "inProgress" } },
              schema: { type: "object" },
            },
          },
          description: "OK",
        },
        "404": {
          description: "Not Found - No in-progress app survey with this ID in the Workspace.",
        },
      },
      summary: "Get App Survey",
      tags: ["Client API - Workspace"],
      servers: [
        {
          url: "https://app.formbricks.com/api/v2",
          description: "Formbricks Client",
        },
      ],
    },
  },
  "/client/{workspaceId}/survey-continuations": {
    post: {
      security: [],
      description:
        "Hands an SDK the earlier answers of the unfinished response a respondent's key continues, for a Website & App survey with Finish later switched on. On a website, the key comes from the `continueKey` in the answer of the save that created the response. A mobile SDK sends `requestSecret` and, when there is nothing to continue, gets a `secret`: the survey sends it as `continueSecret` when it creates its response, whose key is then `<response ID>.<secret>`. The key is sent in the body, never in the URL. The body needs `key`, `requestSecret` or both. `continuedResponse` is null for every reason not to continue: an unknown key, a finished response, or one whose time ran out.",
      parameters: [
        {
          in: "path",
          name: "workspaceId",
          required: true,
          schema: { type: "string" },
          description: "The ID of the Workspace. Deprecated alias `environmentId`.",
        },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              example: { surveyId: "survey123", key: "response123.secret" },
              type: "object",
              required: ["surveyId"],
              anyOf: [{ required: ["key"] }, { required: ["requestSecret"] }],
              additionalProperties: false,
              properties: {
                surveyId: { type: "string" },
                key: { type: "string", minLength: 1, maxLength: 128 },
                requestSecret: { type: "boolean", enum: [true] },
              },
            },
          },
        },
      },
      responses: {
        "200": {
          content: {
            "application/json": {
              example: {
                data: {
                  continuedResponse: {
                    id: "response123",
                    data: { question123: "Earlier answer" },
                    ttc: { question123: 1200 },
                    language: "en-US",
                  },
                  embeddedData: { plan: "pro" },
                },
              },
              schema: { type: "object" },
            },
          },
          description: "OK",
        },
        "400": { description: "Bad Request - The body or the Workspace ID is malformed." },
        "404": {
          description:
            "Not Found - No in-progress app survey with this ID in the Workspace, whatever the key.",
        },
        "413": { description: "Payload Too Large - The body is larger than 16 KB." },
        "429": { description: "Too Many Requests" },
      },
      summary: "Continue Survey Response",
      tags: ["Client API - Response"],
      servers: [
        {
          url: "https://app.formbricks.com/api/v2",
          description: "Formbricks Client",
        },
      ],
    },
  },
  "/client/{workspaceId}/survey-restarts": {
    post: {
      security: [],
      description:
        "Restarts a Website & App survey with Finish later: ends the key a browser or app holds for its unfinished response, which stays as a partial response. The next answer creates a new one. The answer is the same for an unknown key, and repeating the call does no harm.",
      parameters: [
        {
          in: "path",
          name: "workspaceId",
          required: true,
          schema: { type: "string" },
          description: "The ID of the Workspace. Deprecated alias `environmentId`.",
        },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              example: { surveyId: "survey123", key: "response123.secret" },
              type: "object",
              required: ["surveyId", "key"],
              additionalProperties: false,
              properties: {
                surveyId: { type: "string" },
                key: { type: "string", minLength: 1, maxLength: 128 },
              },
            },
          },
        },
      },
      responses: {
        "200": {
          content: {
            "application/json": {
              example: { data: {} },
              schema: { type: "object" },
            },
          },
          description: "OK",
        },
        "400": { description: "Bad Request - The body or the Workspace ID is malformed." },
        "404": { description: "Not Found - No Workspace with this ID." },
        "413": { description: "Payload Too Large - The body is larger than 16 KB." },
        "429": { description: "Too Many Requests" },
      },
      summary: "Restart Survey",
      tags: ["Client API - Response"],
      servers: [
        {
          url: "https://app.formbricks.com/api/v2",
          description: "Formbricks Client",
        },
      ],
    },
  },
  "/client/{workspaceId}/user": {
    post: {
      security: [],
      description:
        "Endpoint for creating or identifying a user within the specified Workspace. If the user already exists, this will identify them and potentially update user attributes. If they don't exist, it will create a new user. Note - Environments are deprecated. Use Workspace/workspaceId terminology.",
      parameters: [
        {
          in: "path",
          name: "workspaceId",
          required: true,
          schema: { type: "string" },
          description: "The ID of the Workspace. Deprecated alias `environmentId`.",
        },
      ],
      requestBody: {
        content: {
          "application/json": {
            schema: { example: { userId: "user123", attributes: {} }, type: "object" },
          },
        },
      },
      responses: {
        "200": {
          content: {
            "application/json": {
              example: { userId: "user123", state: "identified" },
              schema: { type: "object" },
            },
          },
          description: "OK",
        },
        "409": {
          description:
            "A concurrent write blocked the identify update, or contact data changed during it. Earlier write phases may have committed. Reconcile with current contact state before resubmitting.",
          content: {
            "application/json": {
              example: {
                code: "conflict",
                details: {},
                message: "Contact data is busy or changed during the identify update.",
              },
              schema: { type: "object" },
            },
          },
        },
      },
      summary: "Create or Identify User",
      tags: ["Client API - User"],
      servers: [
        {
          url: "https://app.formbricks.com/api/v2",
          description: "Formbricks Client",
        },
      ],
    },
  },
  "/client/{workspaceId}/storage": {
    post: {
      security: [],
      summary: "Upload Private File",
      description:
        "API endpoint for uploading private files. Uploaded files are kept private so that only users with access to the specified Workspace can retrieve them. The endpoint validates the survey ID, file name, and file type from the request body, and returns a signed URL for S3 uploads along with a local upload URL. Note - Environments are deprecated. Use Workspace/workspaceId terminology.",
      tags: ["Client API - File Upload"],
      parameters: [
        {
          in: "path",
          name: "workspaceId",
          required: true,
          schema: {
            type: "string",
          },
          description: "The ID of the Workspace. Deprecated alias `environmentId`.",
        },
      ],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: {
              type: "object",
              properties: {
                surveyId: {
                  type: "string",
                  description: "The ID of the survey associated with the file.",
                },
                fileName: {
                  type: "string",
                  description: "The name of the file to be uploaded.",
                },
                fileType: {
                  type: "string",
                  description: "The MIME type of the file.",
                },
                elementId: {
                  type: "string",
                  description:
                    "The ID of the File upload or Signature element the file is for. The request is refused when the survey has no such upload element. A Signature element accepts only a PNG named `signature.png`, up to 1 MB.",
                },
              },
              required: ["surveyId", "fileName", "fileType", "elementId"],
              example: {
                surveyId: "cm7pr0x2y004o192zmit8cjvb",
                fileName: "example.jpg",
                fileType: "image/jpeg",
                elementId: "upload_element_1",
              },
            },
          },
        },
      },
      responses: {
        "200": {
          description: "OK - Returns the signed URL, presigned fields, updated file name, and file URL.",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  data: {
                    type: "object",
                    properties: {
                      signedUrl: {
                        type: "string",
                        description: "Presigned POST URL for uploading the file to S3-compatible storage.",
                      },
                      presignedFields: {
                        type: "object",
                        additionalProperties: { type: "string" },
                        description: "Presigned POST form fields required by S3-compatible storage.",
                      },

                      updatedFileName: {
                        type: "string",
                        description: "The updated file name after processing.",
                      },
                      fileUrl: {
                        type: "string",
                        description: "URL where the uploaded file can be accessed.",
                      },
                    },
                  },
                },
                example: {
                  data: {
                    signedUrl: "https://s3.example.com/bucket",
                    presignedFields: {
                      key: "uploads/env-id/private/file--fid--uuid.jpg",
                      policy: "<base64-policy>",
                      "x-amz-algorithm": "AWS4-HMAC-SHA256",
                    },
                    updatedFileName: "file--fid--b153ba3e-6602-4bb3-bed9-211b5b1ae463.jpg",
                    fileUrl:
                      "https://app.formbricks.com/storage/cm1ubebtj000614kqe4hs3c67/private/file--fid--b153ba3e-6602-4bb3-bed9-211b5b1ae463.jpg",
                  },
                },
              },
            },
          },
        },
        "400": {
          description: "Bad Request - One or more required fields are missing.",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  error: {
                    type: "string",
                    description: "Detailed error message.",
                  },
                },
                example: {
                  error: "fileName is required",
                },
              },
            },
          },
        },
        "404": {
          description: "Not Found - The specified survey or organization does not exist.",
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  error: {
                    type: "string",
                    description: "Detailed error message.",
                  },
                },
                example: {
                  error: "Survey survey123 not found",
                },
              },
            },
          },
        },
      },
      servers: [
        {
          url: "https://app.formbricks.com/api/v2",
          description: "Formbricks API Server",
        },
      ],
    },
  },
};

// Read the generated openapi.yml from stdin and write the merged document to stdout.
const openapiContent = fs.readFileSync(0, "utf8");

// Parse the YAML content
const openapiDoc = yaml.parse(openapiContent) as { paths: Record<string, unknown> };

// Merge the v1 client endpoints into the parsed content
openapiDoc.paths = {
  ...v1ClientEndpoints,
  ...openapiDoc.paths,
};

// Write the updated content to stdout
process.stdout.write(yaml.stringify(openapiDoc));
