import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";
import type { z } from "zod";
import {
  ZV3ContactAttributeKeyIdParams,
  ZV3CreateContactAttributeKeyBody,
  ZV3PatchContactAttributeKeyBody,
} from "./write-schemas";

const SCHEMAS_DIR = path.resolve(
  __dirname,
  "../../../../../../../docs/api-v3-reference/src/components/schemas"
);
const specExample = (file: string): unknown =>
  (parse(readFileSync(path.join(SCHEMAS_DIR, file), "utf8")) as { example: unknown }).example;

const issuePaths = (schema: z.ZodType, input: unknown): PropertyKey[][] => {
  const parsed = schema.safeParse(input);
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.path);
};

const ID = "clctattrkey0000000000001";
const DIRECTORY_ID = "clctdirectory00000000001";

describe("the contract's examples", () => {
  test.each([
    ["CreateContactAttributeKeyRequest.yml", ZV3CreateContactAttributeKeyBody],
    ["PatchContactAttributeKeyRequest.yml", ZV3PatchContactAttributeKeyBody],
  ] as const)("%s parses", (file, schema) => {
    expect(issuePaths(schema, specExample(file))).toEqual([]);
  });
});

describe("ZV3CreateContactAttributeKeyBody", () => {
  test("defaults dataType to string", () => {
    expect(ZV3CreateContactAttributeKeyBody.parse({ key: "plan_tier" })).toEqual({
      key: "plan_tier",
      dataType: "string",
    });
  });

  test.each([
    ["an unknown key", { key: "plan", workspaceId: ID }, []],
    ["a key that isn't a safe identifier", { key: "Plan Tier" }, ["key"]],
    ["a key starting with a digit", { key: "1plan" }, ["key"]],
    ["a key past 255 characters", { key: `k${"a".repeat(255)}` }, ["key"]],
    ["an empty name", { key: "plan", name: "" }, ["name"]],
    ["a name past 255 characters", { key: "plan", name: "a".repeat(256) }, ["name"]],
    ["a description past 2000 characters", { key: "plan", description: "a".repeat(2001) }, ["description"]],
    ["a NUL in the name", { key: "plan", name: "Pl\u0000an" }, ["name"]],
    ["a NUL in the description", { key: "plan", description: "a\u0000" }, ["description"]],
    ["an unknown data type", { key: "plan", dataType: "boolean" }, ["dataType"]],
  ])("refuses %s", (_label, body, at) => {
    const paths = issuePaths(ZV3CreateContactAttributeKeyBody, body);
    expect(paths.length).toBeGreaterThan(0);
    if (at.length > 0) expect(paths).toContainEqual(at);
  });

  test("takes the caps at their boundary", () => {
    expect(
      issuePaths(ZV3CreateContactAttributeKeyBody, {
        key: `k${"a".repeat(254)}`,
        name: "a".repeat(255),
        description: "a".repeat(2000),
      })
    ).toEqual([]);
  });
});

describe("ZV3PatchContactAttributeKeyBody", () => {
  test("takes an empty patch and a null description", () => {
    expect(issuePaths(ZV3PatchContactAttributeKeyBody, {})).toEqual([]);
    expect(issuePaths(ZV3PatchContactAttributeKeyBody, { description: null })).toEqual([]);
  });

  test("takes the read-only key and dataType, which the operation compares", () => {
    expect(issuePaths(ZV3PatchContactAttributeKeyBody, { key: "plan", dataType: "number" })).toEqual([]);
  });

  test.each([
    ["an unknown key", { type: "custom" }, []],
    ["a NUL in the name", { name: "a\u0000" }, ["name"]],
    ["a non-ISO expectedUpdatedAt", { expectedUpdatedAt: "yesterday" }, ["expectedUpdatedAt"]],
  ])("refuses %s", (_label, body, at) => {
    const paths = issuePaths(ZV3PatchContactAttributeKeyBody, body);
    expect(paths.length).toBeGreaterThan(0);
    if (at.length > 0) expect(paths).toContainEqual(at);
  });
});

describe("ZV3ContactAttributeKeyIdParams", () => {
  test("is strict", () => {
    expect(
      issuePaths(ZV3ContactAttributeKeyIdParams, {
        contactDirectoryId: DIRECTORY_ID,
        contactAttributeKeyId: ID,
        extra: "x",
      })
    ).not.toEqual([]);
    expect(
      issuePaths(ZV3ContactAttributeKeyIdParams, {
        contactDirectoryId: DIRECTORY_ID,
        contactAttributeKeyId: ID,
      })
    ).toEqual([]);
  });
});
