import { describe, expect, test } from "vitest";
import { getWidgetCloseDelay } from "./widget-close-delay";

describe("getWidgetCloseDelay", () => {
  const card = { id: "end", type: "endScreen" } as const;
  const redirect = { id: "end", type: "redirectToUrl", url: "https://example.com" } as const;

  test.each([
    ["no ending: at once", { endings: [] }, 0],
    ["an ending card: after three seconds", { endings: [card] }, 3000],
    ["an ending card that is kept open: never", { endings: [card], keepEndingCardOpen: true }, null],
    ["a redirect: never", { endings: [redirect, card] }, null],
  ])("%s", (_name, survey, delay) => {
    expect(getWidgetCloseDelay(survey)).toBe(delay);
  });
});
