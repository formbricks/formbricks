import { describe, expect, test } from "vitest";
import { ZV3CreateCreativeBody } from "@/app/api/v3/creatives/lib/schemas";
import {
  POPUP_MAX_BORDER_RADIUS,
  POPUP_MAX_DELAY_SECONDS,
  POPUP_MAX_ID_LENGTH,
  POPUP_MAX_ITEMS_PER_SECTION,
  POPUP_MAX_PADDING,
  POPUP_MAX_PLAIN_TEXT_LENGTH,
  POPUP_MAX_SECTIONS,
  POPUP_MAX_TEXT_RUNS,
  POPUP_MAX_URL_LENGTH,
  POPUP_MAX_WIDTH,
  POPUP_MIN_SECTIONS,
  POPUP_MIN_WIDTH,
} from "./popup-limits";

/**
 * The limits module against the generated v3 validators: each cap is accepted at its value and refused
 * one past it, with an issue at the capped field that names the limit. The constants are what the editor
 * reads, so this is what keeps the editor and the API to the same numbers.
 */

const headline = (text: string, id = "h") => ({ id, type: "headline", text: { "en-US": text } });
const section = (items: unknown[], id = "s") => ({
  id,
  background: { type: "none" },
  contentPosition: "middle",
  contentBackground: null,
  items,
});
const styling = (width: number, theme: Record<string, unknown> = {}) => ({
  width,
  overlay: "none",
  overlayColor: null,
  overlayOpacity: null,
  closeOnClickOutside: false,
  theme: {
    customStyles: false,
    backgroundColor: null,
    textColor: null,
    borderColor: null,
    borderRadius: null,
    padding: { desktop: null, phone: null },
    ...theme,
  },
});
const popup = (extra: Record<string, unknown>) => ({
  workspaceId: "clws1234567890123456789012",
  name: "Pop-up",
  type: "popup",
  ...extra,
});
const content = (sections: unknown[]) => ({ content: { accessibleName: null, sections } });
const times = <T>(count: number, make: (index: number) => T): T[] =>
  Array.from({ length: count }, (_, index) => make(index));

/** The first issue at `path`, or `undefined` when the body parses. */
const issueAt = (body: unknown, path: (string | number)[]) =>
  ZV3CreateCreativeBody.safeParse(body).error?.issues.find(
    (issue) => JSON.stringify(issue.path) === JSON.stringify(path)
  );

const CAPS: {
  name: string;
  limit: number;
  body: (count: number) => unknown;
  path: (string | number)[];
}[] = [
  {
    name: "Sections",
    limit: POPUP_MAX_SECTIONS,
    body: (count) => popup(content(times(count, (index) => section([], `s${index}`)))),
    path: ["content", "sections"],
  },
  {
    name: "items in a Section",
    limit: POPUP_MAX_ITEMS_PER_SECTION,
    body: (count) => popup(content([section(times(count, (index) => headline("Hi", `h${index}`)))])),
    path: ["content", "sections", 0, "items"],
  },
  {
    name: "Headline characters",
    limit: POPUP_MAX_PLAIN_TEXT_LENGTH,
    body: (count) => popup(content([section([headline("a".repeat(count))])])),
    path: ["content", "sections", 0, "items", 0, "text", "en-US"],
  },
  {
    name: "Text runs",
    limit: POPUP_MAX_TEXT_RUNS,
    body: (count) =>
      popup(
        content([
          section([{ id: "t", type: "text", text: { "en-US": times(count, () => ({ text: "a" })) } }]),
        ])
      ),
    path: ["content", "sections", 0, "items", 0, "text", "en-US"],
  },
  {
    name: "upload URL characters",
    limit: POPUP_MAX_URL_LENGTH,
    body: (count) =>
      popup(
        content([
          section([
            {
              id: "i",
              type: "image",
              source: "upload",
              url: `/storage/${"a".repeat(count - 9)}`,
              width: "full",
              alt: null,
            },
          ]),
        ])
      ),
    path: ["content", "sections", 0, "items", 0, "url"],
  },
  {
    name: "id characters",
    limit: POPUP_MAX_ID_LENGTH,
    body: (count) => popup(content([section([], "s".repeat(count))])),
    path: ["content", "sections", 0, "id"],
  },
  {
    name: "width",
    limit: POPUP_MAX_WIDTH,
    body: (count) => popup({ styling: styling(count) }),
    path: ["styling", "width"],
  },
  {
    name: "corner radius",
    limit: POPUP_MAX_BORDER_RADIUS,
    body: (count) => popup({ styling: styling(480, { borderRadius: count }) }),
    path: ["styling", "theme", "borderRadius"],
  },
  {
    name: "phone padding",
    limit: POPUP_MAX_PADDING,
    body: (count) => popup({ styling: styling(480, { padding: { desktop: null, phone: count } }) }),
    path: ["styling", "theme", "padding", "phone"],
  },
  {
    name: "delay",
    limit: POPUP_MAX_DELAY_SECONDS,
    body: (count) =>
      popup({
        distribution: {
          showOn: "pageView",
          triggers: [],
          conditions: null,
          displayPercentage: null,
          delaySeconds: count,
        },
      }),
    path: ["distribution", "delaySeconds"],
  },
];

describe("Pop-up limits", () => {
  test.each(CAPS)(
    "$name: $limit is accepted and one more is refused, naming the limit",
    ({ limit, body, path }) => {
      expect(issueAt(body(limit), path)).toBeUndefined();
      const issue = issueAt(body(limit + 1), path);
      expect(issue?.message).toContain(String(limit));
    }
  );

  test("a Pop-up has at least one Section", () => {
    expect(POPUP_MIN_SECTIONS).toBe(1);
    expect(issueAt(popup(content([])), ["content", "sections"])?.message).toContain(
      String(POPUP_MIN_SECTIONS)
    );
  });

  test("the width has a floor: one below it is refused, naming it", () => {
    expect(issueAt(popup({ styling: styling(POPUP_MIN_WIDTH) }), ["styling", "width"])).toBeUndefined();
    expect(
      issueAt(popup({ styling: styling(POPUP_MIN_WIDTH - 1) }), ["styling", "width"])?.message
    ).toContain(String(POPUP_MIN_WIDTH));
  });
});
