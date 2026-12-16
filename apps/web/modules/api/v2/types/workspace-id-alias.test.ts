import { describe, expect, test } from "vitest";
import { z } from "zod";
import { createSchema } from "zod-openapi";
import {
  refineWorkspaceIdOrAlias,
  requireAnyOfOpenApiMeta,
  workspaceIdOrAliasFields,
  workspaceIdOrAliasOpenApiMeta,
} from "./workspace-id-alias";

const ZBody = z
  .object(workspaceIdOrAliasFields)
  .superRefine(refineWorkspaceIdOrAlias)
  .meta(workspaceIdOrAliasOpenApiMeta);

describe("refineWorkspaceIdOrAlias", () => {
  test.each([
    ["workspaceId only", { workspaceId: "clxx1234567890abcdefghijk" }],
    ["environmentId only", { environmentId: "clxx1234567890abcdefghijk" }],
    ["both", { workspaceId: "clxx1234567890abcdefghijk", environmentId: "clyy1234567890abcdefghijk" }],
    // Bodies stripped the alias before it was documented: an unused one must not start failing.
    [
      "a valid workspaceId beside a malformed alias",
      { workspaceId: "clxx1234567890abcdefghijk", environmentId: "Env-1" },
    ],
    [
      "a valid workspaceId beside a null alias",
      { workspaceId: "clxx1234567890abcdefghijk", environmentId: null },
    ],
    [
      "a valid workspaceId beside a numeric alias",
      { workspaceId: "clxx1234567890abcdefghijk", environmentId: 7 },
    ],
  ])("accepts %s", (_, body) => {
    expect(ZBody.safeParse(body).success).toBe(true);
  });

  test("rejects a body whose only ID is a non-string alias", () => {
    expect(ZBody.safeParse({ environmentId: null }).success).toBe(false);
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

  test("names any alias pair, such as workspace teams' projectId", () => {
    const { schema } = createSchema(
      z
        .object({ workspaceId: z.string().optional(), projectId: z.string().optional() })
        .meta(requireAnyOfOpenApiMeta(["workspaceId", "projectId"]))
    );
    expect(schema).toMatchObject({ anyOf: [{ required: ["workspaceId"] }, { required: ["projectId"] }] });
  });
});
