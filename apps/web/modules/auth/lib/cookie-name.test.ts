import { describe, expect, test } from "vitest";
import { cookieNameOf, withoutCookies } from "./cookie-name";

describe("cookieNameOf", () => {
  test.each([
    ["trust_device=v", "trust_device"],
    [" trust_device=v", "trust_device"],
    ["trust_device =v", "trust_device"],
    ["trust_device\t=v", "trust_device"],
    ["trust_device =v", "trust_device"],
    ["a=b=c", "a"],
    ["=v", ""],
  ])("reads %j as %j, the way Better Auth's parsers do", (pair, name) => {
    expect(cookieNameOf(pair)).toBe(name);
  });

  test("has no name for a segment without '=', which the parsers skip", () => {
    expect(cookieNameOf("trust_device")).toBeNull();
  });
});

describe("withoutCookies", () => {
  const isTrust = (name: string) => name === "trust_device";

  test.each([
    "session=s; trust_device=t; other=o",
    "session=s; trust_device =t; other=o",
    "session=s;trust_device\t=t; other=o",
    "session=s; trust_device =t; other=o",
  ])("drops the matching cookie from %j however its name is padded (ENG-7559)", (header) => {
    expect(withoutCookies(header, isTrust)).toBe("session=s; other=o");
  });

  test("keeps segments without '=' and returns an unchanged header untouched", () => {
    expect(withoutCookies("session=s; flag; other=o", isTrust)).toBe("session=s; flag; other=o");
  });
});
