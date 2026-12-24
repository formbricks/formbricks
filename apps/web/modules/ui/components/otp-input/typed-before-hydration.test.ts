import { describe, expect, test, vi } from "vitest";
import { adoptCodeTypedBeforeHydration, getCodeTypedBeforeHydration } from "./typed-before-hydration";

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

describe("adoptCodeTypedBeforeHydration", () => {
  /** Boxes as the DOM left them at mount. */
  const boxesWith = (values: string[]) => values.map((boxValue) => ({ value: boxValue, focus: vi.fn() }));
  const adopt = (boxes: ReturnType<typeof boxesWith>, value = "") => {
    const onChange = vi.fn();
    const frames: Array<() => void> = [];
    adoptCodeTypedBeforeHydration({
      boxes,
      value,
      valueLength: 4,
      onChange,
      nextFrame: (callback) => frames.push(callback),
    });
    return { onChange, frames };
  };

  test("hands a whole code to onChange and focuses the last box a frame later", () => {
    const boxes = boxesWith(["9999", "", "", ""]);
    const { onChange, frames } = adopt(boxes);

    expect(onChange).toHaveBeenCalledWith("9999");
    expect(boxes[3].focus).not.toHaveBeenCalled();
    frames.forEach((frame) => frame());
    expect(boxes[3].focus).toHaveBeenCalledOnce();
  });

  test("hands part of a code to onChange and focuses the box after it", () => {
    const boxes = boxesWith(["12", "", "", ""]);
    const { onChange, frames } = adopt(boxes);

    expect(onChange).toHaveBeenCalledWith("12");
    frames.forEach((frame) => frame());
    expect(boxes[2].focus).toHaveBeenCalledOnce();
  });

  test("does nothing when nothing was typed before hydration", () => {
    const { onChange, frames } = adopt(boxesWith(["", "", "", ""]));

    expect(onChange).not.toHaveBeenCalled();
    expect(frames).toHaveLength(0);
  });

  test("leaves a value the field already had at mount alone", () => {
    const { onChange, frames } = adopt(boxesWith(["1", "2", "", ""]), "12");

    expect(onChange).not.toHaveBeenCalled();
    expect(frames).toHaveLength(0);
  });
});
