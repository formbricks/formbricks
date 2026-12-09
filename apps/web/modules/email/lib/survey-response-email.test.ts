import { beforeEach, describe, expect, test, vi } from "vitest";
import type { TResolvedEmailStyle } from "@formbricks/email";
import { embeddedFieldsFromLegacyInput } from "@formbricks/types/embedded-data-mapping";
import { type TLinkedEmbeddedField } from "@formbricks/types/embedded-data-resolver";
import type { TResponse } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  buildSurveyResponseEmailHtml,
  buildWorkflowEmailHtml,
  resolveResponseRecipient,
  sanitizeEmailHtml,
} from "./survey-response-email";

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

const response = {
  id: "cm9zr4rsp000708l8bqccpfrx",
  surveyId: "cm9zr4mps000008l8btfy1vtz",
  data: { email: "jane@example.com", name: "Jane", utm: "newsletter" },
  variables: { var1: "pro" },
  language: "en-US",
} as unknown as TResponse;

const survey = {
  id: "cm9zr4mps000008l8btfy1vtz",
  blocks: [],
  languages: [],
  variables: [{ id: "var1", name: "plan", type: "text" }],
  hiddenFields: { enabled: true, fieldIds: ["utm"] },
  // The rows are what the accessors read since ENG-2412; a real survey read carries both.
  embeddedFields: embeddedFieldsFromLegacyInput({
    variables: [{ id: "var1", name: "plan", type: "text", value: "" }],
    hiddenFields: { enabled: true, fieldIds: ["utm"] },
  }),
} as unknown as TSurvey;

/** One stored ingested row whose display name need not match the key its value lives under. */
const ingestedRow = (name: string, storageKey: string): TLinkedEmbeddedField => ({
  field: { name, key: null, source: "ingested", dataType: "string", defaultValue: null, locked: false },
  link: { storageKey },
});

describe("resolveResponseRecipient", () => {
  test("uses a literal email `to` directly", () => {
    expect(resolveResponseRecipient("teammate@example.com", response)).toEqual({
      ok: true,
      email: "teammate@example.com",
    });
  });

  test("resolves a question/hidden-field id to a string email in the response", () => {
    expect(resolveResponseRecipient("email", response)).toEqual({ ok: true, email: "jane@example.com" });
  });

  test("resolves a contact-info array element using index [2]", () => {
    const contactResponse = {
      ...response,
      data: { contact: ["Jane", "Doe", "jane@example.com", "+123"] },
    } as unknown as TResponse;
    expect(resolveResponseRecipient("contact", contactResponse)).toEqual({
      ok: true,
      email: "jane@example.com",
    });
  });

  test("fails when the id is missing from the response data", () => {
    const result = resolveResponseRecipient("missing", response);
    expect(result.ok).toBe(false);
  });

  test("fails when the resolved string is not a valid email", () => {
    const badResponse = { ...response, data: { email: "not-an-email" } } as unknown as TResponse;
    const result = resolveResponseRecipient("email", badResponse);
    expect(result.ok).toBe(false);
  });

  test("fails when the contact-info array has no email at index [2]", () => {
    const contactResponse = { ...response, data: { contact: ["Jane", "Doe"] } } as unknown as TResponse;
    const result = resolveResponseRecipient("contact", contactResponse);
    expect(result.ok).toBe(false);
  });
});

describe("buildSurveyResponseEmailHtml", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetTranslate.mockResolvedValue((key: string) => key);
    mockRenderFollowUpEmail.mockResolvedValue("<html>rendered</html>");
    mockParseRecallInfo.mockImplementation((body: string) => body);
    mockGetElementResponseMapping.mockReturnValue([]);
    mockResolveStorageUrl.mockImplementation((url: string) => `https://cdn.example.com/${url}`);
  });

  const sanitizedBodyOf = (html: string): Promise<string> => {
    mockParseRecallInfo.mockReturnValue(html);
    return buildSurveyResponseEmailHtml({
      body: "irrelevant",
      survey,
      response,
      attachResponseData: false,
    }).then(() => mockRenderFollowUpEmail.mock.calls[0][0].body as string);
  };

  test("sanitizes the recall-parsed body before rendering (drops disallowed markup)", async () => {
    mockParseRecallInfo.mockReturnValue('<p>Hi Jane</p><script>alert("x")</script><img src=x>');

    await buildSurveyResponseEmailHtml({
      body: "#recall:name/fallback:there#",
      survey,
      response,
      attachResponseData: false,
    });

    // The trailing `true` is `escapeValues`: recall values are escaped as they are substituted. The
    // allowlist below permits `<a href>` for author-written body HTML, so without escaping a
    // respondent could smuggle a clickable link through an open-text answer into an owner-facing
    // email. The locale is passed explicitly so recalled date answers aren't formatted as en-US.
    //
    // The lookup map is `buildServerEmbeddedValues(response, survey)`, not `response.data`
    // (ENG-2538): a reserved token in a notification body used to render its fallback here while
    // resolving correctly in the live survey. Asserted as a superset — every answer still reachable,
    // plus the reserved values — rather than a literal object, so a catalog addition (ENG-1858) does
    // not fail this test for saying nothing about sanitization.
    expect(mockParseRecallInfo).toHaveBeenCalledWith(
      "#recall:name/fallback:there#",
      expect.objectContaining({ ...response.data, responseId: response.id, surveyId: response.surveyId }),
      response.variables,
      false,
      "en-US",
      undefined,
      true
    );
    // The declared answers are not merely present, they still WIN: `name` is the respondent's, and
    // nothing reserved may overwrite it.
    expect(mockParseRecallInfo.mock.calls[0][1]).toMatchObject(response.data);
    const rendered = mockRenderFollowUpEmail.mock.calls[0][0];
    expect(rendered.body).toBe("<p>Hi Jane</p>");
    expect(rendered.body).not.toContain("<script>");
    expect(rendered.body).not.toContain("<img");
  });

  test("a workflow's own values reach the body's recall, and the survey's value of the same name wins", async () => {
    await buildSurveyResponseEmailHtml({
      body: "#recall:responseLink/fallback:#",
      survey,
      response,
      attachResponseData: false,
      workflowValues: { responseLink: "https://app.example.com/r/1", name: "from the workflow" },
    });

    const lookup = mockParseRecallInfo.mock.calls[0][1];
    expect(lookup.responseLink).toBe("https://app.example.com/r/1");
    expect(lookup).toMatchObject(response.data);
  });

  // Lists used to be stripped while their items were kept, so "1. Banana / 2. Mango" arrived as
  // "BananaMango" on a single line.
  test("keeps ordered list structure and numbering", async () => {
    const body = await sanitizedBodyOf(
      '<p class="fb-editor-paragraph">What I eat in a day</p>' +
        '<ol class="fb-editor-list-ol" start="2">' +
        '<li value="2" class="fb-editor-listitem"><span>Banana</span></li>' +
        '<li value="3" class="fb-editor-listitem"><span>Mango</span></li>' +
        "</ol>"
    );

    expect(body).toBe(
      '<p class="fb-editor-paragraph">What I eat in a day</p>' +
        '<ol class="fb-editor-list-ol" start="2">' +
        '<li value="2" class="fb-editor-listitem"><span>Banana</span></li>' +
        '<li value="3" class="fb-editor-listitem"><span>Mango</span></li>' +
        "</ol>"
    );
  });

  test("keeps unordered and nested list structure", async () => {
    const body = await sanitizedBodyOf("<ul><li>Fruit<ul><li>Banana</li></ul></li><li>Bread</li></ul>");

    expect(body).toBe("<ul><li>Fruit<ul><li>Banana</li></ul></li><li>Bread</li></ul>");
  });

  test("keeps inline formatting and links inside list items", async () => {
    const body = await sanitizedBodyOf(
      "<ul><li><b><strong>bold</strong></b> <i><em>italic</em></i><br />" +
        '<a href="https://formbricks.com">link</a></li></ul>'
    );

    expect(body).toBe(
      "<ul><li><b><strong>bold</strong></b> <i><em>italic</em></i><br />" +
        '<a href="https://formbricks.com">link</a></li></ul>'
    );
  });

  test("keeps http(s) links but drops other schemes, inline styles and event handlers", async () => {
    const body = await sanitizedBodyOf(
      '<p style="color:red" onclick="steal()">' +
        '<a href="https://formbricks.com" target="_blank" rel="noopener">ok</a>' +
        '<a href="javascript:alert(1)">bad</a>' +
        "</p>"
    );

    expect(body).toBe(
      '<p><a href="https://formbricks.com" target="_blank" rel="noopener">ok</a><a>bad</a></p>'
    );
  });

  test("still discards embedded, scripted and layout markup", async () => {
    const body = await sanitizedBodyOf(
      "<script>alert(1)</script><style>p{}</style><iframe src=x></iframe>" +
        '<img src="x" onerror="alert(1)" /><table><tr><td>cell</td></tr></table>'
    );

    expect(body).not.toMatch(/<(script|style|iframe|img|table|tr|td)\b/);
    expect(body).not.toContain("onerror");
  });

  test("omits response data / variables / hidden fields when attachResponseData is off", async () => {
    await buildSurveyResponseEmailHtml({
      body: "Body",
      survey,
      response,
      attachResponseData: false,
      includeVariables: true,
      includeHiddenFields: true,
    });

    const rendered = mockRenderFollowUpEmail.mock.calls[0][0];
    expect(rendered.responseData).toEqual([]);
    expect(rendered.variables).toEqual([]);
    expect(rendered.hiddenFields).toEqual([]);
    expect(mockGetElementResponseMapping).not.toHaveBeenCalled();
  });

  test("includes response data and resolves storage URLs for file/picture elements", async () => {
    mockGetElementResponseMapping.mockReturnValue([
      { element: "Upload", response: ["file1.png"], type: TSurveyElementTypeEnum.FileUpload },
      { element: "Name", response: "Jane", type: TSurveyElementTypeEnum.OpenText },
    ]);

    await buildSurveyResponseEmailHtml({
      body: "Body",
      survey,
      response,
      attachResponseData: true,
    });

    const rendered = mockRenderFollowUpEmail.mock.calls[0][0];
    expect(rendered.responseData).toEqual([
      {
        element: "Upload",
        response: ["https://cdn.example.com/file1.png"],
        type: TSurveyElementTypeEnum.FileUpload,
      },
      { element: "Name", response: "Jane", type: TSurveyElementTypeEnum.OpenText },
    ]);
  });

  test("gates variables behind includeVariables and hidden fields behind includeHiddenFields", async () => {
    const withVars = await buildSurveyResponseEmailHtml({
      body: "Body",
      survey,
      response,
      attachResponseData: true,
      includeVariables: true,
      includeHiddenFields: false,
    });
    expect(withVars).toBe("<html>rendered</html>");

    let rendered = mockRenderFollowUpEmail.mock.calls[0][0];
    expect(rendered.variables).toEqual([{ id: "var1", name: "plan", type: "text", value: "pro" }]);
    expect(rendered.hiddenFields).toEqual([]);

    mockRenderFollowUpEmail.mockClear();

    await buildSurveyResponseEmailHtml({
      body: "Body",
      survey,
      response,
      attachResponseData: true,
      includeVariables: false,
      includeHiddenFields: true,
    });
    rendered = mockRenderFollowUpEmail.mock.calls[0][0];
    expect(rendered.variables).toEqual([]);
    expect(rendered.hiddenFields).toEqual([{ id: "utm", name: "utm", value: "newsletter" }]);
  });

  /**
   * ENG-3233. A shared library field carries a display name the survey does not own, and a renamed
   * local one diverges the same way; the email block is titled by that name while the value is still
   * read from the storage key. Red on main, which titled it `utm_campaign`.
   */
  test("titles a hidden field by its name and reads its value by storage key", async () => {
    const renamedSurvey = {
      ...survey,
      embeddedFields: [ingestedRow("Campaign", "utm_campaign")],
    } as unknown as TSurvey;
    const renamedResponse = {
      ...response,
      data: { ...response.data, utm_campaign: "spring_sale" },
    } as unknown as TResponse;

    await buildSurveyResponseEmailHtml({
      body: "Body",
      survey: renamedSurvey,
      response: renamedResponse,
      attachResponseData: true,
      includeHiddenFields: true,
    });

    expect(mockRenderFollowUpEmail.mock.calls[0][0].hiddenFields).toEqual([
      { id: "utm_campaign", name: "Campaign", value: "spring_sale" },
    ]);
  });

  test("two hidden fields sharing a name stay tellable apart in the email", async () => {
    const collidingSurvey = {
      ...survey,
      embeddedFields: [ingestedRow("Source", "utm_source"), ingestedRow("Source", "referrer")],
    } as unknown as TSurvey;
    const collidingResponse = {
      ...response,
      data: { utm_source: "newsletter", referrer: "google" },
    } as unknown as TResponse;

    await buildSurveyResponseEmailHtml({
      body: "Body",
      survey: collidingSurvey,
      response: collidingResponse,
      attachResponseData: true,
      includeHiddenFields: true,
    });

    expect(
      mockRenderFollowUpEmail.mock.calls[0][0].hiddenFields.map((f: { name: string }) => f.name)
    ).toEqual(["Source", "Source (referrer)"]);
  });

  test("falls back to the default locale when none is provided", async () => {
    await buildSurveyResponseEmailHtml({ body: "Body", survey, response, attachResponseData: false });
    expect(mockGetTranslate).toHaveBeenCalledWith("en-US");
  });

  // The whitelabel logo is persisted as a relative `/storage/...` path. Passed through unresolved it
  // reaches the email as `<img src="/storage/...">`, which no mail client can resolve — the header
  // logo rendered broken in every workflow / follow-up email.
  test("resolves a relative whitelabel logo path to an absolute URL", async () => {
    await buildSurveyResponseEmailHtml({
      body: "Body",
      survey,
      response,
      attachResponseData: false,
      logoUrl: "/storage/wsp123/public/logo--fid--abc.png",
    });

    expect(mockResolveStorageUrl).toHaveBeenCalledWith("/storage/wsp123/public/logo--fid--abc.png");
    expect(mockRenderFollowUpEmail.mock.calls[0][0].logoUrl).toBe(
      "https://cdn.example.com//storage/wsp123/public/logo--fid--abc.png"
    );
  });

  // Callers pass `""` when the organization has no whitelabel logo; that must stay falsy so the
  // template falls back to the default Formbricks logo instead of resolving an empty path.
  test.each([
    ["an empty logo url", ""],
    ["no logo url", undefined],
  ])("leaves the logo unset for %s", async (_label, logoUrl) => {
    await buildSurveyResponseEmailHtml({
      body: "Body",
      survey,
      response,
      attachResponseData: false,
      logoUrl,
    });

    expect(mockResolveStorageUrl).not.toHaveBeenCalled();
    expect(mockRenderFollowUpEmail.mock.calls[0][0].logoUrl).toBeUndefined();
    expect(mockRenderFollowUpEmail.mock.calls[0][0].hideLogo).toBe(false);
  });

  test("renders no logo when the organization removed it (ENG-545)", async () => {
    await buildSurveyResponseEmailHtml({
      body: "Body",
      survey,
      response,
      attachResponseData: false,
      logoUrl: "",
      hideLogo: true,
    });

    expect(mockRenderFollowUpEmail.mock.calls[0][0].hideLogo).toBe(true);
  });
});

describe("buildWorkflowEmailHtml logo", () => {
  test("renders no logo when the organization removed it (ENG-545)", async () => {
    await buildWorkflowEmailHtml({ body: "Body", logoUrl: "", hideLogo: true });

    expect(mockRenderFollowUpEmail.mock.calls.at(-1)?.[0].hideLogo).toBe(true);
  });

  test("keeps the Formbricks fallback when the logo was never removed", async () => {
    await buildWorkflowEmailHtml({ body: "Body", logoUrl: "" });

    expect(mockRenderFollowUpEmail.mock.calls.at(-1)?.[0].hideLogo).toBe(false);
  });
});

describe("buildWorkflowEmailHtml with a Create invite link (ADR 0082)", () => {
  const link = "https://surveys.example.com/i/AbCdEfGhIjKlMnOpQrStUv?lang=de&amp;source=crm";

  beforeEach(() => {
    mockGetTranslate.mockResolvedValue((key: string) => key);
    mockParseRecallInfo.mockImplementation((body: string) => body);
  });

  test("keeps a filled-in link target and the author's text when it cleans the body", async () => {
    await buildWorkflowEmailHtml({
      body: `<p><a href="${link}" target="_blank" rel="noopener noreferrer" title="Create invite · Link">Start the survey</a></p>`,
      logoUrl: "",
    });

    expect(mockRenderFollowUpEmail.mock.calls.at(-1)?.[0].body).toBe(
      `<p><a href="${link}" target="_blank" rel="noopener noreferrer">Start the survey</a></p>`
    );
  });

  test("keeps the link inserted with @ as a clickable address", async () => {
    await buildWorkflowEmailHtml({ body: `<p>Your survey: <a href="${link}">${link}</a></p>`, logoUrl: "" });

    expect(mockRenderFollowUpEmail.mock.calls.at(-1)?.[0].body).toBe(
      `<p>Your survey: <a href="${link}">${link}</a></p>`
    );
  });
});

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
