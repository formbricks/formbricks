/**
 * @vitest-environment jsdom
 */
import { act, createElement, useState } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { OTPInput } from "./index";
import { getCodeTypedBeforeHydration } from "./typed-before-hydration";

describe("getCodeTypedBeforeHydration", () => {
  test("reads a code typed into the first box", () => {
    expect(getCodeTypedBeforeHydration(["9999", "", "", ""], 4)).toBe("9999");
  });

  test("reads the boxes in order and keeps only digits, up to the code's length", () => {
    expect(getCodeTypedBeforeHydration(["1a", " 2", "345", ""], 4)).toBe("1234");
  });

  test("is null when nothing was typed", () => {
    expect(getCodeTypedBeforeHydration(["", "", "", ""], 4)).toBeNull();
    expect(getCodeTypedBeforeHydration(["x", "", "", ""], 4)).toBeNull();
  });
});

/** The boxes as a PIN gate holds them: `OTPInput` with its value in state, reporting each change. */
const Probe = ({ onChange }: Readonly<{ onChange: (value: string) => void }>) => {
  const [value, setValue] = useState("");
  return createElement(OTPInput, {
    value,
    valueLength: 4,
    onChange: (next: string) => {
      onChange(next);
      setValue(next);
    },
  });
};

/** Server-renders the boxes, types into the first one before React hydrates, then hydrates. */
const hydrateAfterTyping = async (typed: string) => {
  const onChange = vi.fn();
  const container = document.createElement("div");
  container.innerHTML = renderToString(createElement(Probe, { onChange: () => {} }));
  document.body.append(container);
  const boxes = () => Array.from(container.querySelectorAll("input"));
  boxes()[0].value = typed;

  await act(async () => {
    hydrateRoot(container, createElement(Probe, { onChange }));
  });
  // Focus moves a frame later, once the digits are in their boxes.
  await act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

  const result = { onChange, values: boxes().map((box) => box.value), focused: document.activeElement };
  const focusIndex = boxes().indexOf(result.focused as HTMLInputElement);
  container.remove();
  return { ...result, focusIndex };
};

describe("OTPInput before hydration", () => {
  test("hands a code typed before hydration to onChange, so a PIN gate still checks it", async () => {
    const { onChange, values } = await hydrateAfterTyping("9999");

    expect(onChange).toHaveBeenCalledWith("9999");
    expect(values).toEqual(["9", "9", "9", "9"]);
  });

  test("keeps part of a code and focuses the box after it", async () => {
    const { onChange, values, focusIndex } = await hydrateAfterTyping("12");

    expect(onChange).toHaveBeenCalledWith("12");
    expect(values).toEqual(["1", "2", "", ""]);
    expect(focusIndex).toBe(2);
  });

  test("leaves the value alone when nothing was typed before hydration", async () => {
    const { onChange, values } = await hydrateAfterTyping("");

    expect(onChange).not.toHaveBeenCalled();
    expect(values).toEqual(["", "", "", ""]);
  });
});
