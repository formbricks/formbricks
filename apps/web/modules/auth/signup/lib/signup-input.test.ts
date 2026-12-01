import { describe, expect, test } from "vitest";
import { SIGNUP_NAME_MAX, ZSignupInput } from "./signup-input";

/**
 * The signup form keeps "Continue with Email" disabled until this schema accepts the fields, so each
 * refusal here is a form a person cannot submit.
 */
const valid = { name: "SignUp Flow User 1", email: "signup1@formbricks.com", password: "Str0ngPassword!" };

const failingFields = (input: Record<string, unknown>): string[] => {
  const result = ZSignupInput.safeParse(input);
  return result.success ? [] : result.error.issues.map((issue) => String(issue.path[0]));
};

describe("ZSignupInput", () => {
  test("accepts a name, an email and a strong password", () => {
    expect(failingFields(valid)).toEqual([]);
  });

  test.each([
    ["no name", { name: "" }, "name"],
    ["a name of only spaces", { name: "   " }, "name"],
    ["a name the signup would refuse as too long", { name: "a".repeat(SIGNUP_NAME_MAX + 1) }, "name"],
    ["an invalid email", { email: "invalid" }, "email"],
    ["an email the signup would refuse as too long", { email: `${"a".repeat(250)}@x.com` }, "email"],
    ["a short password without a capital or a digit", { password: "invalid" }, "password"],
    ["a long password without a capital or a digit", { password: "invalid-password" }, "password"],
  ])("refuses %s, on that field only", (_label, override, field) => {
    expect(new Set(failingFields({ ...valid, ...override }))).toEqual(new Set([field]));
  });
});
