import { expect } from "vitest";
import {
  type TCustomCssScope,
  type TCustomCssWarning,
  ZCustomCssError,
  ZCustomCssWarning,
} from "@formbricks/types/custom-css";
import { type TCustomCssProcessOptions, processCustomCss } from "../index";

export const run = (
  light: string | null,
  dark: string | null = null,
  scope: TCustomCssScope = "survey",
  options?: TCustomCssProcessOptions
) => processCustomCss({ scope, input: { light, dark } }, options);

export const compile = (
  light: string | null,
  dark: string | null = null,
  scope: TCustomCssScope = "survey"
) => {
  const result = run(light, dark, scope);
  if (!result.ok) throw new Error(`expected success, got ${JSON.stringify(result.errors)}`);
  result.warnings.forEach((warning) => ZCustomCssWarning.parse(warning));
  return result;
};

export const reject = (
  light: string | null,
  dark: string | null = null,
  scope: TCustomCssScope = "survey"
) => {
  const result = run(light, dark, scope);
  if (result.ok) throw new Error(`expected failure, got ${JSON.stringify(result.compiled)}`);
  result.errors.forEach((error) => ZCustomCssError.parse(error));
  expect(result).not.toHaveProperty("compiled");
  return result;
};

/** The rules inside the light survey layer. */
export const lightRules = (light: string, scope: TCustomCssScope = "survey") => {
  const { compiled } = compile(light, null, scope);
  const prefix = `@layer fb-${scope}{`;
  expect(compiled.light?.startsWith(prefix)).toBe(true);
  return compiled.light!.slice(prefix.length, -1);
};
export const codes = (warnings: TCustomCssWarning[]) => warnings.map((warning) => warning.code);
