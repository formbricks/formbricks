import type { TFunction } from "i18next";
import { describe, expect, test } from "vitest";
import { BRAND_KIT_NAME_MAX_LENGTH } from "../types";
import { getBrandKitNameFormSchema } from "./validate-name";

const t = ((key: string) => key) as unknown as TFunction;
const schema = getBrandKitNameFormSchema(t);

describe("getBrandKitNameFormSchema", () => {
  test("trims a name", () => {
    expect(schema.parse({ name: "  AEG  " })).toEqual({ name: "AEG" });
  });

  test.each([
    { name: "a blank name", input: "   ", message: "workspace.settings.brand_kits.name_required" },
    {
      name: "a name over the cap",
      input: "x".repeat(BRAND_KIT_NAME_MAX_LENGTH + 1),
      message: "workspace.settings.brand_kits.name_too_long",
    },
  ])("refuses $name with its message", ({ input, message }) => {
    const result = schema.safeParse({ name: input });

    expect(result.success).toBe(false);
    expect(result.error?.issues[0].message).toBe(message);
  });

  test("accepts a name at the cap", () => {
    expect(schema.safeParse({ name: "x".repeat(BRAND_KIT_NAME_MAX_LENGTH) }).success).toBe(true);
  });
});
