import { createElement } from "react";
import { describe, expect, test } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import {
  Body,
  Head,
  Html,
  Section,
  Tailwind,
  Text,
  render,
  renderFollowUpEmail,
  renderLinkSurveyEmail,
} from "../index";
import type { TResolvedEmailStyle } from "../types/email-style";
import { exampleData } from "./example-data";
import { t } from "./mock-translate";

// Render every email with the legal props supplied. The imprint/privacy footer is a
// conditional branch of the shared chrome, so leaving them out would hide anything that
// only goes wrong once that branch renders.
const legal = exampleData.legalProps;

describe("follow-up email direction", () => {
  test("marks the follow-up body and the response/variable/hidden-field text for automatic direction detection", async () => {
    const html = await renderFollowUpEmail({
      ...exampleData.followUpEmail,
      body: "<p>شكرا لملاحظاتك! لقد استلمنا ردك وسنراجعه قريبا.</p>",
      ...legal,
      t,
    });

    // The follow-up body is per-survey authored content in any script, so it gets
    // dir="auto" rather than a hard rtl/ltr — this is the element from the bug report.
    expect(html).toMatch(/<div dir="auto">[\s\S]*?شكرا لملاحظاتك/);
    // Response element labels, variable name/value and hidden-field id/value all carry
    // their own dir="auto" too, since each can hold independently-directioned content.
    expect(html.match(/dir="auto"/g)?.length).toBeGreaterThanOrEqual(6);
  });

  test("keeps an LTR-embedded run (a URL) intact inside RTL variable content", async () => {
    const mixedValue = "شكرا على الرابط https://example.com/survey/123 وملاحظاتك";
    const html = await renderFollowUpEmail({
      ...exampleData.followUpEmail,
      variables: [{ id: "var-1", name: "Link", type: "text", value: mixedValue }],
      ...legal,
      t,
    });

    // dir="auto" lets the mail client's bidi algorithm keep the LTR URL readable; the
    // server must not reorder or otherwise mangle the raw text.
    expect(html).toContain(mixedValue);
  });

  test("marks the open-text response value for automatic direction detection", async () => {
    const html = await renderFollowUpEmail({
      ...exampleData.followUpEmail,
      responseData: [
        {
          element: "ما أكثر ما أعجبك؟",
          response: "كانت خدمة العملاء ممتازة!",
          type: TSurveyElementTypeEnum.OpenText,
        },
      ],
      ...legal,
      t,
    });

    // The value is rendered by renderEmailResponseValue rather than by the template, so a
    // dir="auto" on the label alone would leave the answer under it resolved as LTR.
    expect(html).toMatch(/<p[^>]*dir="auto"[^>]*>كانت خدمة العملاء ممتازة!<\/p>/);
  });

  test("lets the card alignment follow the direction of each element", async () => {
    const html = await renderFollowUpEmail({ ...exampleData.followUpEmail, ...legal, t });

    // dir="auto" only sets `direction`; an inherited `text-align:left` from the card would still
    // pin RTL paragraphs to the left edge. The card uses `text-start`, which resolves per element.
    // Asserting the declaration also proves the email Tailwind engine compiles the utility.
    expect(html).toContain("text-align:start");
    expect(html).not.toContain("text-align:left");
  });

  test("renders LTR follow-ups exactly as before", async () => {
    const html = await renderFollowUpEmail({ ...exampleData.followUpEmail, ...legal, t });

    expect(html).toContain(exampleData.followUpEmail.responseData[0].element);
    expect(html).toContain(exampleData.followUpEmail.variables[0].value);
    expect(html).toContain(exampleData.followUpEmail.hiddenFields[0].value);
  });
});

describe("Tailwind render engine", () => {
  // `react-email`'s own `Tailwind` component — not anything configured in this package — decides
  // which Tailwind version compiles the template classes. Pin that contract: these utilities
  // exist only in v4, so a downgrade would drop the declarations silently.
  test("compiles Tailwind v4 utilities", async () => {
    const html = await render(
      createElement(
        Tailwind,
        null,
        createElement(
          Html,
          null,
          createElement(Head, null),
          createElement(
            Body,
            null,
            createElement(
              Section,
              { className: "inset-shadow-sm shadow-xs" },
              createElement(Text, { className: "text-shadow-lg" }, "v4")
            )
          )
        )
      )
    );

    expect(html).toContain("text-shadow:");
    expect(html).toContain("box-shadow:inset");
  });
});

describe("respondent email in a brand kit's email style (ENG-7910)", () => {
  const style: TResolvedEmailStyle = exampleData.emailStyle;
  const followUp = (overrides: Partial<TResolvedEmailStyle> = {}): Promise<string> =>
    renderFollowUpEmail({
      ...exampleData.followUpEmail,
      emailStyle: { ...style, ...overrides },
      ...legal,
      t,
    });

  /** The inline style of the tag the text sits in. */
  const styleAround = (html: string, text: string): string => {
    const index = html.indexOf(text);
    if (index === -1) throw new Error(`no "${text}" in the email`);
    const tagStart = html.lastIndexOf("<", index);
    const tag = html.slice(tagStart, html.indexOf(">", tagStart) + 1);
    return /style="([^"]*)"/.exec(tag)?.[1] ?? "";
  };

  test("paints the canvas, the card and their text in the kit's colors", async () => {
    const html = await followUp();
    // react-email's Body keeps the background on <body> and puts the rest on the cell inside it.
    const body = /<body\b[^>]*>(?:<!--[^>]*-->)*<table\b[^>]*><tbody><tr><td\b[^>]*>/.exec(html)?.[0] ?? "";

    expect(body).toMatch(/<body\b[^>]*background-color:#fef3c7/);
    expect(body).toMatch(/<td\b[^>]*style="[^"]*background-color:#fef3c7;color:#78350f/);
    expect(html).toMatch(/<table\b[^>]*style="[^"]*background-color:#1f2937[^"]*color:#f9fafb/);
  });

  test("sets the style's font instead of Jost", async () => {
    const html = await followUp({ fontFamily: "Georgia, 'Times New Roman', serif" });

    expect(html).not.toContain("Jost");
    expect(html).toContain("font-family:Georgia, &#x27;Times New Roman&#x27;, serif");
  });

  test("shows the kit's logo, and no logo at all, never the Formbricks one, when it resolves to none", async () => {
    const withLogo = await followUp();
    const withoutLogo = await followUp({ logoUrl: null });

    expect(withLogo).toContain('data-testid="logo-image"');
    expect(withLogo).toContain("https://example.com/acme-logo.png");
    expect(withoutLogo).not.toContain('data-testid="logo-image"');
    expect(withoutLogo).not.toContain('data-testid="default-logo-image"');
    expect(withoutLogo).not.toContain("logo-transparent.png");
  });

  test("ignores the organization logo props once a style decides the logo", async () => {
    const html = await renderFollowUpEmail({
      ...exampleData.followUpEmail,
      logoUrl: "https://example.com/org-logo.png",
      emailStyle: { ...style, logoUrl: null },
      t,
    });

    expect(html).not.toContain("org-logo.png");
  });

  test("puts the kit's footer text first, then the Formbricks line, then the legal line, in Canvas text", async () => {
    const html = await followUp();
    const footerAt = html.indexOf("Main Street 1");
    const sentViaAt = html.indexOf(t("emails.email_template_text_1"));
    const imprintAt = html.indexOf(legal.imprintAddress);

    expect(footerAt).toBeGreaterThan(-1);
    expect(footerAt).toBeLessThan(sentViaAt);
    expect(sentViaAt).toBeLessThan(imprintAt);
    expect(html).toMatch(/<div dir="auto" style="[^"]*color:#78350f"><p>Acme Inc\./);
    expect(styleAround(html, t("emails.email_template_text_1"))).toContain("color:#78350f");
    expect(styleAround(html, legal.imprintAddress)).toContain("color:#78350f");
  });

  test("puts the legal links, which sit on the canvas, in Canvas text, underlined, not Brand", async () => {
    const html = await followUp();

    for (const label of [">Imprint<", ">Privacy Policy<"]) {
      expect(styleAround(html, label)).toContain("color:#78350f");
      expect(styleAround(html, label)).toContain("text-decoration:underline");
      expect(styleAround(html, label)).not.toContain("#e11d48");
    }
  });

  test("keeps the footer's and the body's links as the server styled them", async () => {
    const html = await renderFollowUpEmail({
      ...exampleData.followUpEmail,
      body: '<p><a href="https://card.example.com" style="color:#e11d48">on the card</a></p>',
      emailStyle: style,
      t,
    });

    expect(html).toContain(
      '<a href="https://acme.example.com" style="color:#78350f;text-decoration:underline">'
    );
    expect(html).toContain('<a href="https://card.example.com" style="color:#e11d48">');
  });

  test("drops the Formbricks line when the organization switched it off", async () => {
    const html = await followUp({ showFormbricksBranding: false });

    expect(html).not.toContain(t("emails.email_template_text_1"));
  });

  // The sender's postal address is required in every email, whatever the kit or the branding switch says.
  test.each([
    [
      "follow-up",
      (emailStyle: typeof style) =>
        renderFollowUpEmail({ ...exampleData.followUpEmail, emailStyle, ...legal, t }),
    ],
    [
      "link survey",
      (emailStyle: typeof style) =>
        renderLinkSurveyEmail({ ...exampleData.linkSurveyEmail, logoUrl: "", emailStyle, ...legal, t }),
    ],
  ])(
    "keeps the sender's address, imprint and privacy link in one row of a fully branded %s email",
    async (_name, renderEmail) => {
      const html = await renderEmail({ ...style, footerHtml: null, showFormbricksBranding: false });

      const legalRow = [...html.matchAll(/<p\b[^>]*>.*?<\/p>/gs)]
        .map(([row]) => row)
        .find((row) => row.includes(legal.imprintAddress));
      expect(legalRow).toContain(legal.imprintUrl);
      expect(legalRow).toContain(legal.privacyUrl);
    }
  );

  test("writes the response data, variables and hidden fields in Card text, not slate", async () => {
    const html = await followUp();
    const { responseData, variables, hiddenFields } = exampleData.followUpEmail;

    for (const text of [
      t("emails.response_data"),
      responseData[0].element,
      responseData[0].response,
      variables[0].value,
      hiddenFields[0].value,
    ]) {
      expect(styleAround(html, text)).toContain("color:#f9fafb");
    }
  });

  test("keeps a ranking answer readable on a dark card", async () => {
    const html = await renderFollowUpEmail({
      ...exampleData.followUpEmail,
      responseData: [
        { element: "Rank these", response: ["Speed", "Price"], type: TSurveyElementTypeEnum.Ranking },
      ],
      emailStyle: style,
      t,
    });

    expect(styleAround(html, "Speed")).toContain("color:#f9fafb");
    expect(styleAround(html, "#<!-- -->1")).toContain("color:#f9fafb");
  });

  test("the verification email's button wears Brand and Brand text, and the email has no sign-off", async () => {
    const html = await renderLinkSurveyEmail({
      ...exampleData.linkSurveyEmail,
      logoUrl: "",
      emailStyle: style,
      ...legal,
      t,
    });

    const button =
      /<a href="https:\/\/app\.formbricks\.com\/s\/example-survey-id[^>]*>/.exec(html)?.[0] ?? "";
    expect(button).toContain("background-color:#e11d48;color:#ffffff");
    expect(html).not.toContain(t("emails.email_footer_text_2"));
    expect(styleAround(html, t("emails.verification_email_thanks"))).toContain("color:#f9fafb");
    expect(styleAround(html, t("emails.verification_email_survey_name"))).toContain("color:#f9fafb");
  });

  test("the verification email keeps its sign-off and black button without a style", async () => {
    const html = await renderLinkSurveyEmail({ ...exampleData.linkSurveyEmail, logoUrl: "", t });

    expect(html).toContain(t("emails.email_footer_text_2"));
    expect(html).not.toContain("#e11d48");
  });
});
