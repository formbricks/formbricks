import { describe, expect, test } from "vitest";
import { z } from "zod";
import { ZBaseStyling } from "./styling";
import { ZSurveyWorkspaceOverwrites } from "./surveys/types";
import { ZWorkspaceStyling } from "./workspace";

type TJsonSchemaNode = {
  deprecated?: boolean;
  properties?: Record<string, TJsonSchemaNode>;
  anyOf?: TJsonSchemaNode[];
};

/** Reads a property of a JSON Schema whose nullable fields are `anyOf: [schema, null]`. */
const property = (schema: TJsonSchemaNode, ...path: string[]): TJsonSchemaNode => {
  let node: TJsonSchemaNode | undefined = schema;
  for (const key of path) {
    const object: TJsonSchemaNode | undefined = node?.properties
      ? node
      : node?.anyOf?.find((option) => option.properties);
    node = object?.properties?.[key];
  }
  if (!node) throw new Error(`No property ${path.join(".")}`);
  return node;
};

// ENG-7488 (option 2): the theme fields nothing reads or sets are copied into brand kits unchanged, marked
// deprecated now and removed in a later release. API v1, v3 and MCP writes that send them keep working.
describe("deprecated theme fields", () => {
  const stylingSchema = z.toJSONSchema(ZWorkspaceStyling, { io: "input" }) as TJsonSchemaNode;

  test.each([["isDarkModeEnabled"], ["fontFamily"], ["brandColor", "dark"], ["footerLinkColor", "dark"]])(
    "styling %s is marked deprecated in the generated schema",
    (...path) => {
      expect(property(stylingSchema, ...path).deprecated).toBe(true);
    }
  );

  test("the color slots still in use are not deprecated", () => {
    expect(property(stylingSchema, "buttonBgColor", "dark").deprecated).toBeUndefined();
    expect(property(stylingSchema, "brandColor", "light").deprecated).toBeUndefined();
    expect(property(stylingSchema, "brandColor").deprecated).toBeUndefined();
  });

  test.each([["brandColor"], ["highlightBorderColor"]])(
    "survey workspaceOverwrites.%s is marked deprecated",
    (key) => {
      const schema = z.toJSONSchema(ZSurveyWorkspaceOverwrites, { io: "input" }) as TJsonSchemaNode;
      expect(property(schema, key).deprecated).toBe(true);
      expect(property(schema, "placement").deprecated).toBeUndefined();
    }
  );

  test("styling that sends every deprecated field still parses, values kept", () => {
    const styling = {
      allowStyleOverwrite: true,
      isDarkModeEnabled: true,
      fontFamily: "Inter, sans-serif",
      brandColor: { light: "#0f766e", dark: "#134e4a" },
      footerLinkColor: { light: "#334155", dark: "#cbd5e1" },
    };
    const expected = {
      isDarkModeEnabled: true,
      fontFamily: "Inter, sans-serif",
      brandColor: { light: "#0f766e", dark: "#134e4a" },
      footerLinkColor: { light: "#334155", dark: "#cbd5e1" },
    };
    expect(ZBaseStyling.parse(styling)).toMatchObject(expected);
    expect(ZWorkspaceStyling.parse(styling)).toMatchObject(expected);
  });

  test("survey workspaceOverwrites that send brandColor and highlightBorderColor still parse", () => {
    expect(
      ZSurveyWorkspaceOverwrites.parse({ brandColor: "#0f766e", highlightBorderColor: "#1e40af" })
    ).toEqual({ brandColor: "#0f766e", highlightBorderColor: "#1e40af" });
  });
});
