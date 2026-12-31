import type { Modifier } from "@dnd-kit/core";
import { describe, expect, test } from "vitest";
import { restrictToVerticalAxis } from "./restrict-to-vertical-axis";

type TModifierArgs = Parameters<Modifier>[0];

describe("restrictToVerticalAxis", () => {
  test("drops horizontal movement and keeps the vertical movement and scale", () => {
    const transform = { x: 42, y: -17, scaleX: 1.5, scaleY: 0.5 };

    expect(restrictToVerticalAxis({ transform } as TModifierArgs)).toEqual({
      x: 0,
      y: -17,
      scaleX: 1.5,
      scaleY: 0.5,
    });
  });

  test("does not mutate the transform it is given", () => {
    const transform = { x: 10, y: 20, scaleX: 1, scaleY: 1 };

    restrictToVerticalAxis({ transform } as TModifierArgs);

    expect(transform.x).toBe(10);
  });
});
