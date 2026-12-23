import { describe, expect, test } from "vitest";
import { getScrollbarCss } from "./scrollbar";

describe("getScrollbarCss", () => {
  test("draws a thin scrollbar in the colour on no track, with the standard and the WebKit rules", () => {
    const css = getScrollbarCss(".box", "var(--brand)");

    expect(css).toContain(".box{scrollbar-width:thin;scrollbar-color:var(--brand) transparent}");
    expect(css).toContain(
      ".box::-webkit-scrollbar-thumb{background-color:var(--brand);border:none;border-radius:10px}"
    );
    expect(css).toContain(".box::-webkit-scrollbar-track{background:transparent}");
  });
});
