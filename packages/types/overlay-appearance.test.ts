import { describe, expect, test } from "vitest";
import { ZOverlayColor, ZOverlayOpacity } from "./overlay";
import { getOverlayBackground, isCustomOverlay, resolveOverlayAppearance } from "./overlay-appearance";

// Stored values reach the renderer as raw JSON, so neither field is limited to its declared type.
const NON_VALUES: unknown[] = [undefined, null, true, false, "", {}, [], ["#ffffff"], [50], new Date(0)];

/** What the helpers keep of a raw stored colour and opacity. */
const resolve = (overlayColor: unknown, overlayOpacity: unknown) =>
  resolveOverlayAppearance(null, {
    overlay: "dark",
    overlayColor: overlayColor as string,
    overlayOpacity: overlayOpacity as number,
  });

/** What parsing with the schemas keeps: the valid value, else `null` for unset. */
const parse = (schema: typeof ZOverlayColor | typeof ZOverlayOpacity, value: unknown) => {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

describe("the overlay helpers accept what the overlay schemas accept", () => {
  test.each([
    ...["#fff", "#FFF", "#a1B2c3", "#000000", "#FFFFFF"],
    ...["#ff", "#ffff", "#fffff", "#fffffff", "#ff000080", "#", "fff", "ffffff", "##ffffff"],
    ...["#ggg", "#12345g", " #ffffff", "#ffffff ", "#ffffff\n", "#fff\n#fff", "#ＦＦＦ"],
    ...["red", "rgb(0, 0, 0)", "transparent", "#fff;color:red", 0xffffff],
    ...NON_VALUES,
  ])("colour %j", (color) => {
    const expected = parse(ZOverlayColor, color);

    expect(resolve(color, null).color).toBe(expected);
    expect(isCustomOverlay({ overlay: "dark", color: color as string })).toBe(expected !== null);
    // Painted as the parsed value is: a refused colour keeps the preset's.
    expect(getOverlayBackground({ overlay: "dark", color: color as string, opacity: 40 })).toBe(
      getOverlayBackground({ overlay: "dark", color: expected as string | null, opacity: 40 })
    );
  });

  test.each([
    ...Array.from({ length: 112 }, (_, index) => index - 5),
    ...[9.999, 10.5, 50.5, 99.999, 100.001, 10.0, -0, 1e2, 1e21, Number.EPSILON],
    ...[Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER + 1, Infinity, -Infinity, Number.NaN],
    ...["50", "50%", "0x32", 50n],
    ...NON_VALUES,
  ])("opacity %s", (opacity) => {
    const expected = parse(ZOverlayOpacity, opacity);

    expect(resolve(null, opacity).opacity).toBe(expected);
    expect(isCustomOverlay({ overlay: "dark", opacity: opacity as number })).toBe(expected !== null);
    // Painted as the parsed value is: a refused opacity keeps the preset's.
    expect(getOverlayBackground({ overlay: "dark", color: "#ff0000", opacity: opacity as number })).toBe(
      getOverlayBackground({ overlay: "dark", color: "#ff0000", opacity: expected as number | null })
    );
  });
});
