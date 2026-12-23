import { describe, expect, test } from "vitest";
import { ZContactAttributeKeyInput } from "./contact-attribute-keys";

const base = {
  key: "email",
  name: "Email",
  description: "The contact's email",
};

describe("ZContactAttributeKeyInput", () => {
  test("accepts environmentId as the workspaceId alias", () => {
    expect(
      ZContactAttributeKeyInput.safeParse({
        ...base,
        environmentId: "cld1234567890abcdef123456",
      }).success
    ).toBe(true);
  });

  test("requires workspaceId or environmentId", () => {
    expect(ZContactAttributeKeyInput.safeParse(base).success).toBe(false);
  });
});
