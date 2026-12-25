import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  addNoCodeListeners,
  matchesClickAction,
  removeNoCodeListeners,
  setClickActions,
} from "@/lib/no-code";

/*
 * "Does this element match?" for click actions, moved from the old JS Core's `evaluateNoCodeConfigClick`
 * (`lib/common/utils.ts`). The URL filters are SDK Core's (`web/no-code.ts`).
 */

beforeEach(() => {
  document.body.innerHTML = `
    <button class="buy" id="buy"><svg id="icon"></svg><span id="label">Buy now</span></button>
    <a class="link" id="link">Buy now</a>`;
});

afterEach(() => {
  removeNoCodeListeners();
  setClickActions([]);
});

const byId = (id: string): Element => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`no #${id}`);
  return element;
};

describe("matchesClickAction", () => {
  test("a CSS selector matches the element and anything inside it", () => {
    const action = { name: "Buy", cssSelector: ".buy" };

    expect(matchesClickAction(byId("buy"), action)).toBe(true);
    expect(matchesClickAction(byId("icon"), action)).toBe(true);
    expect(matchesClickAction(byId("link"), action)).toBe(false);
  });

  test("the inner HTML is compared on the element the selector found, not the raw click target", () => {
    const html = '<svg id="icon"></svg><span id="label">Buy now</span>';

    expect(matchesClickAction(byId("label"), { name: "Buy", cssSelector: ".buy", innerHtml: html })).toBe(
      true
    );
    expect(matchesClickAction(byId("label"), { name: "Buy", cssSelector: ".buy", innerHtml: "Buy" })).toBe(
      false
    );
  });

  test("inner HTML alone matches the clicked element itself", () => {
    expect(matchesClickAction(byId("link"), { name: "Buy", innerHtml: "Buy now" })).toBe(true);
    expect(matchesClickAction(byId("buy"), { name: "Buy", innerHtml: "Buy now" })).toBe(false);
  });

  test("an invalid selector, or no selector at all, matches nothing and never throws", () => {
    expect(matchesClickAction(byId("buy"), { name: "Buy", cssSelector: "[[" })).toBe(false);
    expect(matchesClickAction(byId("buy"), { name: "Buy" })).toBe(false);
  });
});

describe("the click listener", () => {
  test("reports the click actions a click matched, and nothing for a click that matched none", () => {
    const onEvent = vi.fn<Parameters<typeof addNoCodeListeners>[0]>();
    setClickActions([
      { name: "Buy", cssSelector: ".buy" },
      { name: "Link", cssSelector: ".link" },
    ]);
    addNoCodeListeners(onEvent);

    byId("label").dispatchEvent(new MouseEvent("click", { bubbles: true }));
    document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));

    expect(onEvent.mock.calls).toEqual([[{ kind: "click", actionNames: ["Buy"] }]]);
  });
});
