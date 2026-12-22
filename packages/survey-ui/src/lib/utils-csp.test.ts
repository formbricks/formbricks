import { describe, expect, test } from "vitest";
import { removeStyleAttributes } from "./utils";

// Under a strict `style-src` the browser reports every element it parses with a style attribute, so the
// attribute has to leave the raw string before anything parses it. Whether the markup then stays clean in
// the shipped bundle is checked in a real browser by apps/web/playwright/survey-csp.spec.ts; this table
// owns the spellings of the attribute the regex has to recognise.
describe("removeStyleAttributes", () => {
  test.each([
    ["double-quoted", '<p style="color: red;">Hi</p>', "<p>Hi</p>"],
    ["single-quoted", "<p style='color: red;'>Hi</p>", "<p>Hi</p>"],
    ["empty", '<p style="">Hi</p>', "<p>Hi</p>"],
    ["upper case", '<p STYLE="color: red;">Hi</p>', "<p>Hi</p>"],
    ["after another attribute", '<p class="a" style="color: red;">Hi</p>', '<p class="a">Hi</p>'],
    ["after a newline", '<p class="a"\nstyle="color: red;">Hi</p>', '<p class="a">Hi</p>'],
    ["after a tab", '<p\tstyle="color: red;">Hi</p>', "<p>Hi</p>"],
    ["with spaces around =", '<p style = "color: red;">Hi</p>', "<p>Hi</p>"],
    [
      "nested, as the editor saves it",
      '<p dir="ltr"><span style="white-space: pre-wrap;">Hi</span></p>',
      '<p dir="ltr"><span>Hi</span></p>',
    ],
    ["a value that contains >", '<p style="background: url(a>b)">Hi</p>', "<p>Hi</p>"],
    [
      "next to an attribute whose value mentions style",
      `<a title="Choose style = 'casual'" style="color: red">Hi</a>`,
      `<a title="Choose style = 'casual'">Hi</a>`,
    ],
    ["unquoted", "<p style=color:red>Hi</p>", "<p>Hi</p>"],
    ["unquoted, among other attributes", "<p class=a style=color:red id=b>Hi</p>", "<p class=a id=b>Hi</p>"],
    ["unquoted, with an empty value", "<p style=>Hi</p>", "<p>Hi</p>"],
    ["with no value at all", "<p style>Hi</p>", "<p>Hi</p>"],
    ["next to a data- attribute", '<p data-style="x" style="y">Hi</p>', '<p data-style="x">Hi</p>'],
    ["right after a closing quote", '<p title="x"style="color:red">Hi</p>', '<p title="x">Hi</p>'],
    ["right after a closing quote, unquoted", "<p class='a'style=color:red>Hi</p>", "<p class='a'>Hi</p>"],
    ["right after a slash", '<br/style="clear: both">', "<br/>"],
    ["after several spaces", '<p    style="x">Hi</p>', "<p   >Hi</p>"],
    ["in a self-closing tag", '<br style="clear: both" />', "<br />"],
    ["in every tag of a string", '<p style="a">x</p><p style="b">y</p>', "<p>x</p><p>y</p>"],
  ])("removes a style attribute: %s", (_, html, expected) => {
    expect(removeStyleAttributes(html)).toBe(expected);
  });

  test.each([
    ["a data- attribute", '<p data-style="x">Hi</p>'],
    ["a class named style", '<p class="style">Hi</p>'],
    ["markup without styles", '<p class="a">Hi</p>'],
    ["plain text", "Tom & Jerry"],
    ["the word style in text", "<p>the style guide</p>"],
    ["text that looks like an attribute", `<p>Choose style = 'casual' or style="bold"</p>`],
    ["an attribute value that looks like one", `<a title="Choose style = 'casual'">Hi</a>`],
    ["an unquoted value that contains style=", "<p title=style=x>Hi</p>"],
    ["text after an unquoted attribute", "<a href=x>style=y</a>"],
    ["a style element", '<style media="print">p { color: red }</style>'],
    ["a stray <", "1 < 2 and style='x' > 0"],
  ])("leaves %s alone", (_, html) => {
    expect(removeStyleAttributes(html)).toBe(html);
  });

  // A run of whitespace inside a tag, followed by something that is not an attribute name, used to be
  // rescanned from every position: n spaces cost n squared steps (1.9 s at 40,000 on a fast machine). One
  // whitespace character at most belongs to the attribute, so the rest of the run is still there after it.
  test.each([
    ["spaces", " "],
    ["tabs", "\t"],
  ])("takes one whitespace character with the attribute, not a whole run: %s", (_, space) => {
    const run = space.repeat(1_000);

    expect(removeStyleAttributes(`<p${space}${run}style="color: red;">Hi</p>`)).toBe(`<p${run}>Hi</p>`);
  });

  // One run of 64,000 against 16 of 4,000: as long when linear, 16 times as long when each position rescans
  // the run. Both run here in turns and the fastest round counts. While the ratio looks too high, more rounds
  // follow, because a busy runner may leave no quiet one in five; a quadratic scan stays at 16.
  test.each([
    ["spaces then >", " ", ">"],
    ["spaces then /", " ", "/>"],
    ["tabs then =", "\t", "=>"],
  ])("scans a long run of whitespace in linear time: %s", (_, space, end) => {
    const time = (length: number, times: number) => {
      const html = `<p${space.repeat(length)}${end}`;
      const started = performance.now();
      for (let call = 0; call < times; call += 1) removeStyleAttributes(html);
      return performance.now() - started;
    };
    const fastest = { large: Infinity, small: Infinity };
    const until = performance.now() + 1000;
    for (
      let round = 0;
      round < 5 || (fastest.large / fastest.small >= 4 && performance.now() < until);
      round += 1
    ) {
      fastest.large = Math.min(fastest.large, time(64_000, 1));
      fastest.small = Math.min(fastest.small, time(4_000, 16));
    }
    expect(fastest.large / fastest.small).toBeLessThan(4);
  });
});
