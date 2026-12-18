// @vitest-environment jsdom
import { afterEach, describe, expect, test, vi } from "vitest";
import { replayValueTypedBeforeHydration } from "./replay-typed-value";

/**
 * A server-rendered field showing `shown`, hydrated the way React does it: React records the shown value
 * through the field's own `value` setter and reports an input event as a change only when the field no
 * longer holds the recorded value.
 */
const hydratedField = (tag: "input" | "textarea", type: string, shown: string) => {
  const field = document.createElement(tag);
  if (field instanceof HTMLInputElement) field.type = type;
  field.value = shown;
  document.body.appendChild(field);

  const prototypeValue = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")!;
  let recorded = field.value;
  Object.defineProperty(field, "value", {
    configurable: true,
    get: (): string => prototypeValue.get!.call(field) as string,
    set: (next: string) => {
      recorded = next;
      prototypeValue.set!.call(field, next);
    },
  });

  const onChange = vi.fn<(value: string) => void>();
  field.addEventListener("input", () => {
    if (field.value === recorded) return;
    recorded = field.value;
    onChange(field.value);
  });
  return { field, onChange };
};

describe("replayValueTypedBeforeHydration", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test.each([
    ["an input", "input", "email"],
    ["a textarea", "textarea", ""],
  ] as const)("hands the text typed into %s before hydration to onChange", (_, tag, type) => {
    const { field, onChange } = hydratedField(tag, type, "typed@example.com");

    replayValueTypedBeforeHydration(field, "seed@example.com");

    expect(onChange).toHaveBeenCalledExactlyOnceWith("typed@example.com");
    expect(field.value).toBe("typed@example.com");
  });

  test.each([
    ["the field shows the rendered value", "text", "42", 42],
    ["the browser rewrote the rendered value, not the user", "number", "", "not a number"],
    ["the field is uncontrolled", "text", "typed", undefined],
  ])("sends nothing when %s", (_, type, shown, value) => {
    const { field, onChange } = hydratedField("input", type, shown);

    replayValueTypedBeforeHydration(field, value);

    expect(onChange).not.toHaveBeenCalled();
  });

  test("sends nothing for a disabled field", () => {
    const { field, onChange } = hydratedField("input", "text", "typed");
    field.disabled = true;

    replayValueTypedBeforeHydration(field, "seed");

    expect(onChange).not.toHaveBeenCalled();
  });
});
