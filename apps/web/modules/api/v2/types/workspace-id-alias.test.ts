import { describe, expect, test } from "vitest";
import { z } from "zod";
import { createSchema } from "zod-openapi";
import {
  MAX_WORKSPACE_ID_LENGTH,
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

  test.each([7, ""])("discards a %j alias rather than coercing it", (environmentId) => {
    const result = ZBody.safeParse({ workspaceId: "clxx1234567890abcdefghijk", environmentId });
    expect(result.success).toBe(true);
    expect(result.data?.environmentId).toBeUndefined();
  });

  test("keeps a null alias as null, which reads as absent", () => {
    const result = ZBody.safeParse({ workspaceId: "clxx1234567890abcdefghijk", environmentId: null });
    expect(result.success).toBe(true);
    expect(result.data?.environmentId).toBeNull();
  });

  test.each([null, 7, ""])("rejects a body whose only ID is a %j alias", (environmentId) => {
    expect(ZBody.safeParse({ environmentId }).success).toBe(false);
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

  test("documents the alias as any value, and an ID only where it stands alone", () => {
    const { schema } = createSchema(ZBody, { io: "input" });
    const { properties, anyOf } = schema as {
      properties: Record<string, Record<string, unknown>>;
      anyOf: unknown[];
    };
    expect(properties.environmentId).toEqual({ deprecated: true, description: expect.any(String) });
    expect(anyOf).toContainEqual({
      required: ["environmentId"],
      properties: {
        environmentId: {
          type: "string",
          minLength: 1,
          maxLength: MAX_WORKSPACE_ID_LENGTH,
          pattern: properties.workspaceId.pattern,
        },
      },
    });
    // The alias is documented with the shape `workspaceId` is generated with, cap and pattern alike.
    expect(properties.workspaceId).toMatchObject({
      maxLength: MAX_WORKSPACE_ID_LENGTH,
      pattern: expect.any(String),
    });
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
