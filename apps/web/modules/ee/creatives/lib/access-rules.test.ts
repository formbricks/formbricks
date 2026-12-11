import { describe, expect, test } from "vitest";
import { hasCreatives } from "./access-rules";

describe("Creatives access rules (ENG-6602)", () => {
  // A licence that loses Creatives hides them like any other feature: there is no read-only middle level.
  test("only full access has Creatives", () => {
    expect([hasCreatives("full"), hasCreatives("none")]).toEqual([true, false]);
  });
});
