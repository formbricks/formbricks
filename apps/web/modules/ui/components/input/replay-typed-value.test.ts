// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { replayValueTypedBeforeHydration } from "./replay-typed-value";

const field = (type: string, shown: string) => {
  const input = document.createElement("input");
  input.type = type;
  input.value = shown;
  document.body.appendChild(input);
  const inputEvents = vi.fn<(value: string) => void>();
  input.addEventListener("input", () => inputEvents(input.value));
  return { input, inputEvents };
};

describe("replayValueTypedBeforeHydration", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("replays text typed before hydration as an input event that keeps the text", () => {
    const { input, inputEvents } = field("email", "typed@example.com");

    replayValueTypedBeforeHydration(input, "seed@example.com");

    expect(inputEvents).toHaveBeenCalledExactlyOnceWith("typed@example.com");
    expect(input.value).toBe("typed@example.com");
  });

  test("sends nothing when the field shows the rendered value", () => {
    const { input, inputEvents } = field("text", "42");

    replayValueTypedBeforeHydration(input, 42);

    expect(inputEvents).not.toHaveBeenCalled();
  });

  test.each([
    ["an uncontrolled field", "text", undefined],
    ["a checkbox, whose value is not typed", "checkbox", "on-server"],
  ])("sends nothing for %s", (_, type, value) => {
    const { input, inputEvents } = field(type, "typed");

    replayValueTypedBeforeHydration(input, value);

    expect(inputEvents).not.toHaveBeenCalled();
  });
});
