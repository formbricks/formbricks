// @vitest-environment happy-dom
import { describe, expect, test, vi } from "vitest";
import { renderSurvey } from "./umd";

/** Every call to the `Function` constructor, from before the renderer's first module is evaluated. */
const compiled = vi.hoisted(() => {
  const calls: unknown[][] = [];
  globalThis.Function = new Proxy(Function, {
    construct(target, args) {
      calls.push(args);
      return Reflect.construct(target, args) as object;
    },
    apply(target, thisArg, args) {
      calls.push(args);
      return Reflect.apply(target, thisArg, args) as unknown;
    },
  });
  return calls;
});

describe("UMD entry", () => {
  // On a host page without 'unsafe-eval', one `new Function` is a CSP violation on that site, even inside a
  // try/catch (ENG-3969). Zod 4 probes it when the first object schema is built, which happened at load.
  test("never calls the Function constructor while the renderer loads", async () => {
    expect(renderSurvey).toBeTypeOf("function");
    expect(compiled).toEqual([]);

    // The recorder does see zod's probe, or the empty list above would prove nothing. It has to come
    // second: zod probes once per page, so an earlier one would hide a probe made by the renderer.
    const { z } = await import("zod");
    z.object({ probe: z.string() });
    expect(compiled).not.toEqual([]);
  });
});
