import { describe, expect, test } from "vitest";
import { z } from "zod";
import { createSchema } from "zod-openapi";
import { refineWorkspaceIdOrAlias, workspaceIdOrAliasOpenApiMeta } from "./workspace-id-alias";

const ZBody = z
  .object({ workspaceId: z.string().optional(), environmentId: z.string().optional() })
  .superRefine(refineWorkspaceIdOrAlias)
  .meta(workspaceIdOrAliasOpenApiMeta);

describe("refineWorkspaceIdOrAlias", () => {
  test.each([
    ["workspaceId only", { workspaceId: "w" }],
    ["environmentId only", { environmentId: "e" }],
    ["both", { workspaceId: "w", environmentId: "e" }],
  ])("accepts %s", (_, body) => {
    expect(ZBody.safeParse(body).success).toBe(true);
  });

  test("rejects a body with neither, on workspaceId", () => {
    const result = ZBody.safeParse({});
    expect(result.success).toBe(false);
    expect(result.error?.issues).toEqual([
      expect.objectContaining({
        path: ["workspaceId"],
        message: "Either workspaceId or environmentId must be provided",
      }),
    ]);
  });
});

describe("workspaceIdOrAliasOpenApiMeta", () => {
  test("documents that at least one of the two is required", () => {
    const { schema } = createSchema(ZBody, { io: "input" });
    expect(schema).toMatchObject({
      anyOf: [{ required: ["workspaceId"] }, { required: ["environmentId"] }],
    });
    expect(schema).not.toHaveProperty("oneOf");
  });
});
