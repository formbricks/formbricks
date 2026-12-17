import { describe, expect, test } from "vitest";
import { createSchema } from "zod-openapi";
import { ZUserInput, ZUserInputPatch } from "./users";

const documented = (schema: typeof ZUserInput | typeof ZUserInputPatch) =>
  createSchema(schema, { io: "input" }).schema as {
    properties: Record<string, { pattern?: string; enum?: string[] }>;
  };

describe.each([
  ["create", ZUserInput],
  ["update", ZUserInputPatch],
])("the %s request body", (_, schema) => {
  const { properties } = documented(schema);
  const namePattern = new RegExp(properties.name.pattern ?? "", "u");

  test.each(["John Doe", "  John Doe  ", "\tJohn Doe\n", "O'Brien-Smith, Jr.", "Élodie", "e\u0301mile"])(
    "documents a name the server accepts, %j, as valid",
    (name) => {
      expect(schema.safeParse({ name }).error?.issues.some((i) => i.path[0] === "name")).toBeFalsy();
      expect(namePattern.test(name)).toBe(true);
    }
  );

  test.each(["", "   ", "John\tDoe", "John<script>"])(
    "documents a name the server rejects, %j, as invalid",
    (name) => {
      expect(schema.safeParse({ name }).error?.issues.some((i) => i.path[0] === "name")).toBe(true);
      expect(namePattern.test(name)).toBe(false);
    }
  );

  test("leaves dashboard_viewer, which API keys may not assign, out of the role enum", () => {
    expect(properties.role.enum).toEqual(["owner", "manager", "member"]);
    // Validation is unchanged: the route still refuses it with 403, not 422.
    expect(
      schema.safeParse({ role: "dashboard_viewer" }).error?.issues.some((i) => i.path[0] === "role")
    ).toBeFalsy();
  });
});
