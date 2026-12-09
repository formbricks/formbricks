import { describe, expect, test } from "vitest";
import { z } from "zod";
import { ZV3BrandKitPatchBody } from "./schemas";

/**
 * ENG-7488 (option 2): the dead theme fields stay accepted on brand kit writes, and the schema the v3 route
 * and the MCP brand kit tools parse (and publish as JSON Schema) marks them deprecated.
 */
describe("v3 / MCP brand kit PATCH with deprecated theme fields", () => {
  const styling = {
    allowStyleOverwrite: true,
    isDarkModeEnabled: false,
    fontFamily: "Inter, sans-serif",
    brandColor: { light: "#0f766e", dark: "#134e4a" },
    footerLinkColor: { light: "#334155", dark: "#cbd5e1" },
  };

  test("a body that sends them still parses, values kept", () => {
    const parsed = ZV3BrandKitPatchBody.safeParse({ styling });

    expect(parsed.success).toBe(true);
    expect(parsed.data?.styling).toMatchObject(styling);
  });

  test("the published input schema marks them deprecated", () => {
    const schema = z.toJSONSchema(ZV3BrandKitPatchBody, { io: "input" });
    const text = JSON.stringify(schema);

    // isDarkModeEnabled, fontFamily, brandColor.dark and footerLinkColor.dark.
    expect(text.match(/"deprecated":true/g)).toHaveLength(4);
  });
});
