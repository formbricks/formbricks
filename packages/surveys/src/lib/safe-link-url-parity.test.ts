import { describe, expect, test } from "vitest";
import { isSafeLinkUrl as isSafeLinkUrlOnRender } from "@formbricks/survey-ui";
import { getSafeLinkUrlIssue, isSafeLinkUrl as isSafeLinkUrlOnWrite } from "@formbricks/types/common";

// `@formbricks/survey-ui` cannot import `@formbricks/types`, so it keeps its own copy of the link scheme
// allowlist. This package renders CTA and ending-card links through that copy, so it is where the two are
// held equal: a scheme allowed on write but not on render would silently stop opening, and one allowed on
// render but not on write would open a value no write path should have stored.
const LINKS = [
  "https://example.com",
  "HTTPS://example.com",
  "http://example.com/docs",
  "mailto:support@example.com",
  "MAILTO:support@example.com",
  "tel:+123456789",
  "TEL:+123456789",
  "javascript:alert(1)",
  "JavaScript:alert(1)",
  " javascript:alert(1)",
  "java\tscript:alert(1)",
  "\u0001javascript:alert(1)",
  "data:text/html,<script>alert(1)</script>",
  "vbscript:msgbox(1)",
  "ftp://example.com",
  "file:///etc/passwd",
  // Plausible next additions: whichever list gains one first trips the parity check.
  "sms:+123456789",
  "whatsapp://send?phone=123",
  "geo:37.786971,-122.399677",
  "blob:https://example.com/uuid",
  "//example.com",
  "example.com",
];

describe("link scheme allowlist parity between write and render", () => {
  test.each(LINKS)("the write and render gates agree on %j", (url) => {
    expect(isSafeLinkUrlOnRender(url)).toBe(isSafeLinkUrlOnWrite(url));
  });

  test.each(LINKS.filter((url) => getSafeLinkUrlIssue(url) === null))(
    "the renderer opens %j, which the write check accepts",
    (url) => {
      expect(isSafeLinkUrlOnRender(url)).toBe(true);
    }
  );
});
