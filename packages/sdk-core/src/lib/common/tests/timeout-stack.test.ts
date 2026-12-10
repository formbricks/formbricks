import { afterEach, describe, expect, test } from "vitest";
import type { TTimerId } from "@/bridge/timers";
import { TimeoutStack } from "@/lib/common/timeout-stack";

/*
 * Moved from packages/js-core/src/lib/common/tests/timeout-stack.test.ts (ENG-2849): the `fired` flag
 * and the entries `add` retires. The tests that need a survey on screen are in widget.test.ts,
 * page-url.test.ts and no-code.test.ts.
 */

const id = (n: number): TTimerId => n as unknown as TTimerId;

afterEach(() => {
  TimeoutStack.getInstance().clear();
});

describe("TimeoutStack", () => {
  test("markFired flips only the entry with the given id", () => {
    const stack = TimeoutStack.getInstance();
    stack.add("eventA", id(111));
    stack.add("eventB", id(222));

    stack.markFired(id(111));

    expect(stack.getTimeouts()).toEqual([
      { event: "eventA", timeoutId: id(111), fired: true },
      { event: "eventB", timeoutId: id(222), fired: false },
    ]);
  });

  test("markFired ignores an id that is not on the stack", () => {
    const stack = TimeoutStack.getInstance();
    stack.add("eventA", id(111));

    stack.markFired(id(999));

    expect(stack.getTimeouts()).toEqual([{ event: "eventA", timeoutId: id(111), fired: false }]);
  });

  test("add drops the same action's spent entry, but keeps another action's", () => {
    const stack = TimeoutStack.getInstance();
    stack.add("pageView", id(111));
    stack.markFired(id(111));
    stack.add("otherAction", id(222));
    stack.markFired(id(222));

    stack.add("pageView", id(333));

    expect(stack.getTimeouts()).toEqual([
      { event: "otherAction", timeoutId: id(222), fired: true },
      { event: "pageView", timeoutId: id(333), fired: false },
    ]);
  });

  test("add retires an entry whose timeout id a new timer reuses", () => {
    const stack = TimeoutStack.getInstance();
    stack.add("firstAction", id(5));
    stack.markFired(id(5));

    // A browser may hand id 5 out again once its timer has run; markFired below must mark the new entry.
    stack.add("secondAction", id(5));
    stack.markFired(id(5));

    expect(stack.getTimeouts()).toEqual([{ event: "secondAction", timeoutId: id(5), fired: true }]);
  });

  test("add keeps a still-pending entry for the same action", () => {
    const stack = TimeoutStack.getInstance();
    stack.add("pageView", id(111));
    stack.add("pageView", id(222));

    expect(stack.getTimeouts()).toEqual([
      { event: "pageView", timeoutId: id(111), fired: false },
      { event: "pageView", timeoutId: id(222), fired: false },
    ]);
  });
});
