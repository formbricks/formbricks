import { describe, expect, test } from "vitest";
import { readTrimmedQueryParam } from "./query-params";

describe("readTrimmedQueryParam", () => {
  test("returns the trimmed value", () => {
    expect(readTrimmedQueryParam(new URLSearchParams("cursor=%20abc%20"), "cursor")).toBe("abc");
  });

  test.each(["", "cursor=", "cursor=%20%20"])("reads %j as absent", (query) => {
    expect(readTrimmedQueryParam(new URLSearchParams(query), "cursor")).toBeUndefined();
  });
});
