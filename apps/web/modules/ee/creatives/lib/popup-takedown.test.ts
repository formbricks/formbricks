import { describe, expect, test } from "vitest";
import type { TPopupOpener } from "./popup-opener-api";
import { getPopupTakedownKind, planPopupTakedown, planUnknownPopupTakedown } from "./popup-takedown";

const opener = (id: string, status: TPopupOpener["state"]["status"]): TPopupOpener => ({
  id,
  name: `Banner ${id}`,
  type: "banner",
  state: { status, reason: null },
});

describe("getPopupTakedownKind", () => {
  test("a pause or a close takes the openers down; a resume doesn't", () => {
    expect(getPopupTakedownKind("paused")).toBe("pause");
    expect(getPopupTakedownKind("completed")).toBe("close");
    expect(getPopupTakedownKind("inProgress")).toBeNull();
  });
});

describe("planPopupTakedown", () => {
  test("names every creative that opens the Pop-up, drafts and paused ones too", () => {
    const openers = [opener("a", "active"), opener("b", "draft"), opener("c", "paused")];

    expect(planPopupTakedown({ type: "popup", kind: "archive", openers })).toEqual({
      kind: "archive",
      openers,
    });
  });

  test("asks nothing for a change that takes nothing down, without openers, or for another type", () => {
    const openers = [opener("a", "active")];

    expect(planPopupTakedown({ type: "popup", kind: null, openers })).toBeNull();
    expect(planPopupTakedown({ type: "popup", kind: "pause", openers: [] })).toBeNull();
    expect(planPopupTakedown({ type: "banner", kind: "pause", openers })).toBeNull();
  });
});

describe("planUnknownPopupTakedown", () => {
  test("still asks, with no openers named and the list marked unknown, so the Pop-up can be stopped", () => {
    expect(planUnknownPopupTakedown("pause")).toEqual({
      kind: "pause",
      openers: [],
      isOpenerListUnknown: true,
    });
  });
});
