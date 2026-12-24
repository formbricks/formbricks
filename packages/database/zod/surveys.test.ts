import { describe, expect, test } from "vitest";
import { z } from "zod";
import { ZSurveyWithoutQuestionType } from "./surveys";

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

describe("ZSurveyWithoutQuestionType", () => {
  test("keeps deprecated theme metadata in the v2 survey schema", () => {
    const styling = z.toJSONSchema(ZSurveyWithoutQuestionType.shape.styling, {
      io: "input",
    }) as TJsonSchemaNode;
    const workspaceOverwrites = z.toJSONSchema(ZSurveyWithoutQuestionType.shape.workspaceOverwrites, {
      io: "input",
    }) as TJsonSchemaNode;

    expect(property(styling, "isDarkModeEnabled").deprecated).toBe(true);
    expect(property(styling, "brandColor", "dark").deprecated).toBe(true);
    expect(property(workspaceOverwrites, "brandColor").deprecated).toBe(true);
    expect(property(workspaceOverwrites, "highlightBorderColor").deprecated).toBe(true);
  });
});
