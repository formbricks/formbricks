import { describe, expect, test } from "vitest";
import { sanitizeBrandKitEmailFooter } from "./email-footer";

describe("sanitizeBrandKitEmailFooter", () => {
  test("keeps bold, italic, links and line breaks as the footer editor writes them", () => {
    const html =
      '<p dir="ltr"><b><strong>Acme Inc.</strong></b><br /><i><em>Since 1920</em></i> · <a href="https://acme.com" rel="noopener" target="_blank">acme.com</a></p>';
    expect(sanitizeBrandKitEmailFooter(html)).toBe(html);
  });

  test("drops lists and headings but keeps their text", () => {
    expect(sanitizeBrandKitEmailFooter("<h1>Acme</h1><ul><li>One</li><li>Two</li></ul>")).toBe("AcmeOneTwo");
  });

  test("drops any style, script, image and button marker an author sends", () => {
    expect(
      sanitizeBrandKitEmailFooter(
        '<p style="color:red" onclick="x()">Hi<script>alert(1)</script><img src="https://x.test/a.png"><a data-button href="https://acme.com" style="color:red">Go</a></p>'
      )
    ).toBe('<p>Hi<a href="https://acme.com">Go</a></p>');
  });

  test("keeps links to web and email addresses only", () => {
    expect(
      sanitizeBrandKitEmailFooter(
        '<a href="javascript:alert(1)">A</a><a href="mailto:a@b.c">B</a><a href="data:text/html,x">C</a>'
      )
    ).toBe('<a>A</a><a href="mailto:a@b.c">B</a><a>C</a>');
  });

  test("a footer with no visible text is no footer", () => {
    expect(sanitizeBrandKitEmailFooter('<p dir="ltr"><br></p>')).toBeNull();
    expect(sanitizeBrandKitEmailFooter("<p> &nbsp; </p>")).toBeNull();
    expect(sanitizeBrandKitEmailFooter("<script>alert(1)</script>")).toBeNull();
  });
});
