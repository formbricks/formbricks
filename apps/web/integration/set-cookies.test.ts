import { describe, expect, test } from "vitest";
import { applySetCookies } from "./set-cookies";

const responseSetting = (...setCookies: string[]): Headers => {
  const headers = new Headers();
  for (const setCookie of setCookies) headers.append("set-cookie", setCookie);
  return headers;
};

const PAST = "Thu, 01 Jan 1970 00:00:00 GMT";
const FUTURE = "Fri, 01 Jan 2100 00:00:00 GMT";

describe("applySetCookies", () => {
  test("replaces a cookie by name and keeps the others", () => {
    expect(applySetCookies("a=1; b=2", responseSetting("a=3; Path=/; HttpOnly"))).toBe("a=3; b=2");
  });

  test.each([
    ["Max-Age=0", `a=; Max-Age=0`],
    ["a negative Max-Age", `a=; Max-Age=-1`],
    ["a past Expires without Max-Age", `a=; Expires=${PAST}`],
    ["Max-Age=0 even with a future Expires", `a=; Max-Age=0; Expires=${FUTURE}`],
  ])("drops a cookie the response expires: %s", (_name, setCookie) => {
    expect(applySetCookies("a=1; b=2", responseSetting(setCookie))).toBe("b=2");
  });

  // RFC 6265 §5.3: a valid Max-Age decides, and overrides Expires.
  test.each([
    ["a positive Max-Age with a past Expires", `a=3; Max-Age=60; Expires=${PAST}`],
    ["a future Expires", `a=3; Expires=${FUTURE}`],
    ["an invalid Max-Age, falling back to a future Expires", `a=3; Max-Age=soon; Expires=${FUTURE}`],
  ])("keeps a live replacement: %s", (_name, setCookie) => {
    expect(applySetCookies("a=1; b=2", responseSetting(setCookie))).toBe("a=3; b=2");
  });
});
