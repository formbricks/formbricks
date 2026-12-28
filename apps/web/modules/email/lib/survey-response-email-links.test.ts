import { createElement } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TResolvedEmailStyle } from "@formbricks/email";
import { sanitizeBrandKitEmailFooter } from "@/modules/brand-kits/lib/email-footer";
import {
  buildSurveyResponseEmailHtml,
  buildWorkflowEmailHtml,
  sanitizeEmailCanvasHtml,
  sanitizeEmailHtml,
} from "./survey-response-email";
import { response, survey } from "./survey-response-email.fixtures";

/** Links and buttons in a survey response or Send email body, and in a kit's footer (ENG-7910, ENG-7920). */

const {
  mockRenderFollowUpEmail,
  mockGetElementResponseMapping,
  mockParseRecallInfoIntoHtml,
  mockResolveStorageUrl,
  mockGetTranslate,
} = vi.hoisted(() => ({
  mockRenderFollowUpEmail: vi.fn(),
  mockGetElementResponseMapping: vi.fn(),
  mockParseRecallInfoIntoHtml: vi.fn(),
  mockResolveStorageUrl: vi.fn(),
  mockGetTranslate: vi.fn(),
}));

vi.mock("@formbricks/email", () => ({
  renderFollowUpEmail: mockRenderFollowUpEmail,
}));

vi.mock("@/lib/responses", () => ({
  getElementResponseMapping: mockGetElementResponseMapping,
}));

vi.mock("@/lib/utils/recall", () => ({
  RECALL_MAX_INSERTED_LENGTH: 100_000,
  parseRecallInfoIntoHtml: mockParseRecallInfoIntoHtml,
}));

vi.mock("@/modules/storage/utils", () => ({
  resolveStorageUrl: mockResolveStorageUrl,
}));

vi.mock("@/lingodotdev/server", () => ({
  getTranslate: mockGetTranslate,
}));

describe("links in an email body or footer (ENG-7910)", () => {
  const emailStyle: TResolvedEmailStyle = {
    brandColor: "#e11d48",
    brandTextColor: "#ffffff",
    cardBackgroundColor: "#1f2937",
    cardTextColor: "#f9fafb",
    canvasBackgroundColor: "#fef3c7",
    canvasTextColor: "#78350f",
    logoUrl: null,
    footerHtml: null,
    fontFamily: "Arial, Helvetica, sans-serif",
    showFormbricksBranding: true,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetTranslate.mockResolvedValue((key: string) => key);
    mockRenderFollowUpEmail.mockResolvedValue("<html>rendered</html>");
    mockParseRecallInfoIntoHtml.mockImplementation((body: string) => ({ html: body, truncated: false }));
    mockGetElementResponseMapping.mockReturnValue([]);
  });

  test("writes Brand on every link and drops the style the author sent", () => {
    const html = sanitizeEmailHtml(
      '<p><a href="https://a.example.com" style="color:#000;background:url(https://track.example.com)">A</a>' +
        ' <b><a href="https://b.example.com">B</a></b></p>',
      emailStyle
    );

    expect(html).toBe(
      '<p><a href="https://a.example.com" style="color:#e11d48">A</a>' +
        ' <b><a href="https://b.example.com" style="color:#e11d48">B</a></b></p>'
    );
  });

  test("leaves links without any inline style when no style is given, as today", () => {
    // A color the style gate would let through: only the link rule keeps it out.
    const html = sanitizeEmailHtml('<a href="https://a.example.com" style="color:#000000">A</a>');

    expect(html).toBe('<a href="https://a.example.com">A</a>');
  });

  test("writes nothing a color check would not pass, even if a caller hands it something else", () => {
    const html = sanitizeEmailHtml('<a href="https://a.example.com">A</a>', {
      brandColor: "red;background:url(https://track.example.com)",
      brandTextColor: "#ffffff",
    });

    expect(html).toBe('<a href="https://a.example.com">A</a>');
  });

  test("writes Canvas text, underlined, on a link that sits on the canvas, and Brand on one on the card", () => {
    const footer = '<p><a href="https://a.example.com" style="color:#000">A</a></p>';

    expect(sanitizeEmailCanvasHtml(footer, emailStyle)).toBe(
      '<p><a href="https://a.example.com" style="color:#78350f;text-decoration:underline">A</a></p>'
    );
    expect(sanitizeEmailHtml(footer, emailStyle)).toBe(
      '<p><a href="https://a.example.com" style="color:#e11d48">A</a></p>'
    );
  });

  test("keeps an email link's mailto target, in the footer and as a button, and still drops other schemes", () => {
    expect(sanitizeEmailCanvasHtml('<p><a href="mailto:help@acme.com">Email us</a></p>', emailStyle)).toBe(
      '<p><a href="mailto:help@acme.com" style="color:#78350f;text-decoration:underline">Email us</a></p>'
    );
    expect(
      sanitizeEmailHtml('<a data-button href="mailto:help@acme.com">Email us</a>', emailStyle)
    ).toContain('<a data-button href="mailto:help@acme.com" style="');
    expect(sanitizeEmailHtml('<a href="javascript:alert(1)">x</a>', emailStyle)).not.toContain("href");
  });

  test.each([
    { location: "email body", sanitize: sanitizeEmailHtml },
    { location: "brand kit footer", sanitize: sanitizeBrandKitEmailFooter },
  ])("strips SVG animations from the $location while keeping the HTTPS link", ({ sanitize }) => {
    const html = sanitize(
      '<svg><a id="link" href="https://example.com">Details</a>' +
        '<animate href="#link" attributeName="xlink:href:x" values="javascript:void(0)"></animate></svg>'
    );

    expect(html).not.toMatch(/<(?:svg|animate|set)\b|javascript:/i);
    expect(html).toMatch(/<a\b[^>]*\bhref=["']https:\/\/example\.com["']/i);
    expect(html).toContain("Details");
  });

  test("never lets an author style other tags", () => {
    const html = sanitizeEmailHtml('<p style="color:red"><span style="color:red">x</span></p>', emailStyle);

    expect(html).toBe("<p><span>x</span></p>");
  });

  test("a survey response email styles the body's links and hands the style to the layout", async () => {
    mockParseRecallInfoIntoHtml.mockReturnValue({
      html: '<p><a href="https://a.example.com" style="color:#000">A</a></p>',
      truncated: false,
    });

    await buildSurveyResponseEmailHtml({
      body: "irrelevant",
      survey,
      response,
      attachResponseData: false,
      emailStyle,
    });

    const rendered = mockRenderFollowUpEmail.mock.calls[0][0];
    expect(rendered.body).toBe('<p><a href="https://a.example.com" style="color:#e11d48">A</a></p>');
    expect(rendered.emailStyle).toEqual(emailStyle);
  });

  test("a workflow email styles the body's links and hands the style to the layout", async () => {
    await buildWorkflowEmailHtml({ body: '<p><a href="https://a.example.com">A</a></p>', emailStyle });

    const rendered = mockRenderFollowUpEmail.mock.calls[0][0];
    expect(rendered.body).toBe('<p><a href="https://a.example.com" style="color:#e11d48">A</a></p>');
    expect(rendered.emailStyle).toEqual(emailStyle);
  });
});

describe("buttons in an email body (ENG-7920)", () => {
  const emailStyle: TResolvedEmailStyle = {
    brandColor: "#e11d48",
    brandTextColor: "#fefce8",
    cardBackgroundColor: "#1f2937",
    cardTextColor: "#f9fafb",
    canvasBackgroundColor: "#fef3c7",
    canvasTextColor: "#78350f",
    logoUrl: null,
    footerHtml: null,
    fontFamily: "Arial, Helvetica, sans-serif",
    showFormbricksBranding: true,
  };

  /**
   * The button the server writes: the fill, padding and radius on the link, so all of it is clickable, in
   * react-email's `Button` markup (Outlook's padding included), and the fill again on the cell as a fallback.
   */
  const button = (anchorAttributes: string, label: string, fill: string, text: string) =>
    '<table role="presentation" border="0" cellpadding="0" cellspacing="0" style="margin:16px 0"><tr>' +
    `<td align="center" bgcolor="${fill}" style="border-radius:6px">` +
    `<a data-button ${anchorAttributes} style="line-height:100%;text-decoration:none;display:inline-block;max-width:100%;mso-padding-alt:0px;background-color:${fill};color:${text};border-radius:6px;padding:12px 24px">` +
    '<span><!--[if mso]><i style="mso-font-width:400%;mso-text-raise:18px" hidden>&#8202;&#8202;&#8202;</i><![endif]--></span>' +
    `<span style="max-width:100%;display:inline-block;line-height:120%;mso-padding-alt:0px;mso-text-raise:9px">${label}</span>` +
    '<span><!--[if mso]><i style="mso-font-width:400%" hidden>&#8202;&#8202;&#8202;&#8203;</i><![endif]--></span>' +
    "</a></td></tr></table>";

  /** The inline style of the button's link. */
  const linkStyle = (html: string): string => /<a data-button[^>]* style="([^"]*)"/.exec(html)?.[1] ?? "";

  test("puts the fill, the padding and the radius on the link itself, so the whole button is clickable", () => {
    const html = sanitizeEmailHtml('<a data-button href="https://a.example.com">Go</a>', emailStyle);
    const style = linkStyle(html);

    expect(style).toContain("display:inline-block");
    expect(style).toContain("background-color:#e11d48");
    expect(style).toContain("border-radius:6px");
    expect(style).toContain("padding:12px 24px");
    // The cell keeps only a fallback fill for clients that ignore the link's.
    expect(html).toContain('<td align="center" bgcolor="#e11d48" style="border-radius:6px">');
  });

  test("writes the same Outlook padding markup as the team emails' EmailButton", async () => {
    const { EmailButton, Tailwind, render } =
      await vi.importActual<typeof import("@formbricks/email")>("@formbricks/email");
    // Inside Tailwind, as `EmailTemplate` renders it: its padding comes from Tailwind classes.
    const teamEmail = await render(
      createElement(
        Tailwind,
        null,
        createElement(EmailButton, { label: "Go", href: "https://a.example.com", emailStyle })
      )
    );
    const outlookPadding = (html: string): string[] =>
      html.match(/<!--\[if mso\]>[\s\S]*?<!\[endif\]-->/g) ?? [];

    const html = sanitizeEmailHtml('<a data-button href="https://a.example.com">Go</a>', emailStyle);

    expect(outlookPadding(teamEmail)).toHaveLength(2);
    expect(outlookPadding(html)).toEqual(outlookPadding(teamEmail));
  });

  test("sends a marked link as a button in Brand and Brand text", () => {
    const html = sanitizeEmailHtml(
      '<p><a data-button href="https://a.example.com" target="_blank" rel="noopener noreferrer">Start the survey</a></p>',
      emailStyle
    );

    expect(html).toBe(
      `<div>${button('href="https://a.example.com" target="_blank" rel="noopener noreferrer"', "Start the survey", "#e11d48", "#fefce8")}</div>`
    );
  });

  test("keeps the text around a button and a plain link in Brand", () => {
    const html = sanitizeEmailHtml(
      '<p dir="ltr">Hi, <a data-button href="https://a.example.com">Go</a> or <a href="https://b.example.com">read more</a></p><p>Thanks</p>',
      emailStyle
    );

    expect(html).toBe(
      `<div dir="ltr">Hi, ${button('href="https://a.example.com"', "Go", "#e11d48", "#fefce8")}` +
        ' or <a href="https://b.example.com" style="color:#e11d48">read more</a></div><p>Thanks</p>'
    );
  });

  test("drops the style an author puts on a button, whatever the marker's value", () => {
    const html = sanitizeEmailHtml(
      '<a style="background:url(https://track.example.com);padding:40px" data-button="no" href="https://a.example.com">Go</a>',
      emailStyle
    );

    expect(html).toBe(button('href="https://a.example.com"', "Go", "#e11d48", "#fefce8"));
  });

  test("an author cannot write the button's markup or its styles", () => {
    const html = sanitizeEmailHtml(
      '<table><tr><td bgcolor="#000000" style="padding:99px"><a href="https://a.example.com">A</a></td></tr></table>' +
        "<p>&lt;a data-button&gt;fake&lt;/a&gt;</p>",
      emailStyle
    );

    expect(html).toBe(
      '<a href="https://a.example.com" style="color:#e11d48">A</a><p>&lt;a data-button&gt;fake&lt;/a&gt;</p>'
    );
  });

  test("without a style a button is black with white text, as the kit-less email button is", () => {
    const html = sanitizeEmailHtml('<a data-button href="https://a.example.com">Go</a>');

    expect(html).toBe(button('href="https://a.example.com"', "Go", "#000000", "#ffffff"));
  });

  test("writes nothing but hex colors into the button, even if a caller hands it something else", () => {
    const html = sanitizeEmailHtml('<a data-button href="https://a.example.com">Go</a>', {
      brandColor: "red;background:url(https://track.example.com)",
      brandTextColor: "#ffffff",
    });

    expect(html).toBe(button('href="https://a.example.com"', "Go", "#000000", "#ffffff"));
  });

  test("a workflow email sends the button in the step kit's colors", async () => {
    mockGetTranslate.mockResolvedValue((key: string) => key);
    mockParseRecallInfoIntoHtml.mockImplementation((body: string) => ({ html: body, truncated: false }));

    await buildWorkflowEmailHtml({
      body: '<p><a data-button href="https://a.example.com">Start the survey</a></p>',
      emailStyle,
    });

    expect(mockRenderFollowUpEmail.mock.calls.at(-1)?.[0].body).toBe(
      `<div>${button('href="https://a.example.com"', "Start the survey", "#e11d48", "#fefce8")}</div>`
    );
  });
});
