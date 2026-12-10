import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TResolvedEmailStyle } from "@formbricks/email";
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
  mockParseRecallInfo,
  mockResolveStorageUrl,
  mockGetTranslate,
} = vi.hoisted(() => ({
  mockRenderFollowUpEmail: vi.fn(),
  mockGetElementResponseMapping: vi.fn(),
  mockParseRecallInfo: vi.fn(),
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
  parseRecallInfo: mockParseRecallInfo,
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
    mockParseRecallInfo.mockImplementation((body: string) => body);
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

  test("never lets an author style other tags", () => {
    const html = sanitizeEmailHtml('<p style="color:red"><span style="color:red">x</span></p>', emailStyle);

    expect(html).toBe("<p><span>x</span></p>");
  });

  test("a survey response email styles the body's links and hands the style to the layout", async () => {
    mockParseRecallInfo.mockReturnValue('<p><a href="https://a.example.com" style="color:#000">A</a></p>');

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

  /** The button the server writes, as Outlook needs it: the padding and the fill on a table cell. */
  const button = (anchorAttributes: string, label: string, fill: string, text: string) =>
    '<table role="presentation" border="0" cellpadding="0" cellspacing="0" style="margin:16px 0"><tr>' +
    `<td align="center" bgcolor="${fill}" style="background-color:${fill};border-radius:6px;padding:12px 24px">` +
    `<a data-button ${anchorAttributes} style="color:${text};text-decoration:none">${label}</a>` +
    "</td></tr></table>";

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
    mockParseRecallInfo.mockImplementation((body: string) => body);

    await buildWorkflowEmailHtml({
      body: '<p><a data-button href="https://a.example.com">Start the survey</a></p>',
      emailStyle,
    });

    expect(mockRenderFollowUpEmail.mock.calls.at(-1)?.[0].body).toBe(
      `<div>${button('href="https://a.example.com"', "Start the survey", "#e11d48", "#fefce8")}</div>`
    );
  });
});
