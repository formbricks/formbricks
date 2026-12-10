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
  renderAccountDeletedEmail,
  renderAccountDeletionEmail,
  renderAttachmentExportFailedEmail,
  renderAttachmentExportReadyEmail,
  renderEmailCustomizationPreviewEmail,
  renderEmbedSurveyPreviewEmail,
  renderFollowUpEmail,
  renderForgotPasswordEmail,
  renderInviteAcceptedEmail,
  renderInviteEmail,
  renderLinkSurveyEmail,
  renderMemberRetentionNoticeEmail,
  renderNewEmailVerification,
  renderPasswordResetNotifyEmail,
  renderResponseFinishedEmail,
  renderSsoRecoveryFactorsRemovedEmail,
  renderSsoSignInHintEmail,
  renderSurveyRetentionNoticeEmail,
  renderVerificationEmail,
} from "../index";
import type { TResolvedEmailStyle } from "../types/email-style";
import { exampleData } from "./example-data";
import { t } from "./mock-translate";

// `elements` is pre-processed by the web app rather than by the template, so the
// preview fixture does not carry it. Keep a minimal stand-in here.
const responseFinishedElements = [
  {
    element: "What did you like most?",
    response: "The customer service was excellent!",
    type: TSurveyElementTypeEnum.OpenText,
  },
];

// Render every email with the legal props supplied. The imprint/privacy footer is a
// conditional branch of the shared chrome, so leaving them out would hide anything that
// only goes wrong once that branch renders.
const legal = exampleData.legalProps;

const renderers: [string, () => Promise<string>][] = [
  [
    "renderVerificationEmail",
    () => renderVerificationEmail({ ...exampleData.verificationEmail, ...legal, t }),
  ],
  [
    "renderForgotPasswordEmail",
    () => renderForgotPasswordEmail({ ...exampleData.forgotPasswordEmail, ...legal, t }),
  ],
  [
    "renderAccountDeletionEmail",
    () => renderAccountDeletionEmail({ ...exampleData.deleteAccountEmail, ...legal, t }),
  ],
  [
    "renderNewEmailVerification",
    () => renderNewEmailVerification({ ...exampleData.newEmailVerification, ...legal, t }),
  ],
  ["renderPasswordResetNotifyEmail", () => renderPasswordResetNotifyEmail({ ...legal, t })],
  ["renderAccountDeletedEmail", () => renderAccountDeletedEmail({ ...legal, t })],
  [
    "renderSsoRecoveryFactorsRemovedEmail",
    () =>
      renderSsoRecoveryFactorsRemovedEmail({
        ...exampleData.ssoRecoveryFactorsRemovedEmail,
        ...legal,
        t,
      }),
  ],
  [
    "renderSsoSignInHintEmail",
    () => renderSsoSignInHintEmail({ ...exampleData.ssoSignInHintEmail, ...legal, t }),
  ],
  [
    "renderSurveyRetentionNoticeEmail",
    () => renderSurveyRetentionNoticeEmail({ ...exampleData.surveyRetentionNoticeEmail, ...legal, t }),
  ],
  [
    "renderAttachmentExportReadyEmail",
    () => renderAttachmentExportReadyEmail({ ...exampleData.attachmentExportReadyEmail, ...legal, t }),
  ],
  [
    "renderAttachmentExportFailedEmail",
    () => renderAttachmentExportFailedEmail({ ...exampleData.attachmentExportFailedEmail, ...legal, t }),
  ],
  [
    "renderMemberRetentionNoticeEmail",
    () => renderMemberRetentionNoticeEmail({ ...exampleData.memberRetentionNoticeEmail, ...legal, t }),
  ],
  ["renderInviteEmail", () => renderInviteEmail({ ...exampleData.inviteEmail, ...legal, t })],
  [
    "renderInviteAcceptedEmail",
    () => renderInviteAcceptedEmail({ ...exampleData.inviteAcceptedEmail, ...legal, t }),
  ],
  [
    "renderLinkSurveyEmail",
    () => renderLinkSurveyEmail({ ...exampleData.linkSurveyEmail, logoUrl: "", ...legal, t }),
  ],
  [
    "renderEmbedSurveyPreviewEmail",
    () => renderEmbedSurveyPreviewEmail({ ...exampleData.embedSurveyPreviewEmail, ...legal, t }),
  ],
  [
    "renderResponseFinishedEmail",
    () =>
      renderResponseFinishedEmail({
        ...exampleData.responseFinishedEmail,
        elements: responseFinishedElements,
        ...legal,
        t,
      }),
  ],
  [
    "renderEmailCustomizationPreviewEmail",
    () =>
      renderEmailCustomizationPreviewEmail({ ...exampleData.emailCustomizationPreviewEmail, ...legal, t }),
  ],
  ["renderFollowUpEmail", () => renderFollowUpEmail({ ...exampleData.followUpEmail, ...legal, t })],
];

describe.each(renderers)("%s", (_name, renderEmail) => {
  test("returns a complete standalone HTML document", async () => {
    const html = await renderEmail();

    expect(html).toMatch(/^<!DOCTYPE html/i);
    expect(html).toContain("</html>");
  });

  test("resolves every translation key instead of leaking raw keys", async () => {
    const html = await renderEmail();

    expect(html).not.toMatch(/\b(?:emails|common)\.[a-z0-9_]+/);
  });

  test("inlines Tailwind utilities as styles rather than shipping class names", async () => {
    const html = await renderEmail();

    // Mail clients ignore stylesheets, so `<Tailwind>` has to inline the utilities.
    // Assert the shape, not the design tokens: `justify-center` on the shared body has
    // no react-email default equivalent, so seeing it inline proves the Tailwind pass
    // ran, and re-tuning the chrome's spacing or sizing cannot churn this test.
    expect(html).toContain("justify-content:center");
    expect(html).not.toMatch(/class="[^"]*\bmax-w-[a-z0-9]/);
  });
});

describe("translation threading", () => {
  test("passes interpolation values through to the rendered copy", async () => {
    const html = await renderForgotPasswordEmail({
      verifyLink: exampleData.forgotPasswordEmail.verifyLink,
      linkValidityInMinutes: 30,
      t,
    });

    expect(html).toContain("The link is valid for 30 minutes.");
  });

  test("interpolates caller data into the notification copy", async () => {
    const html = await renderResponseFinishedEmail({
      ...exampleData.responseFinishedEmail,
      responseCount: 15,
      elements: responseFinishedElements,
      t,
    });

    expect(html).toContain(exampleData.responseFinishedEmail.survey.name);
    // The response that triggered the notification is not "more", so the CTA counts 14.
    expect(html).toContain("View 14 more responses");
  });

  test("falls back to the summary CTA when this is the only response", async () => {
    const html = await renderResponseFinishedEmail({
      ...exampleData.responseFinishedEmail,
      responseCount: 1,
      elements: responseFinishedElements,
      t,
    });

    expect(html).toContain("View survey summary");
    expect(html).not.toContain("more responses");
  });

  test("points both opt-out links at the account notifications page", async () => {
    const { WEBAPP_URL, survey, organization, workspaceId } = exampleData.responseFinishedEmail;
    const html = await renderResponseFinishedEmail({
      ...exampleData.responseFinishedEmail,
      elements: responseFinishedElements,
      t,
    });

    expect(html).toContain(
      `${WEBAPP_URL}/account/settings/notifications?type=alert&amp;elementId=${survey.id}`
    );
    expect(html).toContain(
      `${WEBAPP_URL}/account/settings/notifications?type=unsubscribedOrganizationIds&amp;elementId=${organization.id}`
    );
    expect(html).not.toContain(`/workspaces/${workspaceId}/settings/notifications`);
    expect(html).toContain(`${WEBAPP_URL}/workspaces/${workspaceId}/surveys/${survey.id}/responses`);
  });
});

describe("Signature response", () => {
  const signatureUrl = "/storage/ws1/private/surveys/s1/elements/e1/signature--fid--abc.png";
  const elements = [
    { element: "Please sign", response: signatureUrl, type: TSurveyElementTypeEnum.Signature },
  ];

  test("the response notification names the signature without carrying its link", async () => {
    const html = await renderResponseFinishedEmail({
      ...exampleData.responseFinishedEmail,
      elements,
      t,
    });

    expect(html).toContain("Link to the signature is not included for data privacy reasons");
    expect(html).not.toContain("signature--fid--abc");
  });

  test("the follow-up email does not carry the link either", async () => {
    const html = await renderFollowUpEmail({
      ...exampleData.followUpEmail,
      responseData: elements,
      t,
    });

    expect(html).toContain("Link to the signature is not included for data privacy reasons");
    expect(html).not.toContain("signature--fid--abc");
  });
});

describe("survey retention notice", () => {
  const notice = exampleData.surveyRetentionNoticeEmail;

  test("opens by naming only the policy whose list the email carries", async () => {
    const responsesOnly = await renderSurveyRetentionNoticeEmail({
      ...notice,
      archivedSurveys: [],
      ...legal,
      t,
    });
    const surveysOnly = await renderSurveyRetentionNoticeEmail({
      ...notice,
      responseDeletions: [],
      ...legal,
      t,
    });
    const both = await renderSurveyRetentionNoticeEmail({ ...notice, ...legal, t });

    expect(responsesOnly).toContain("Acme automatically deletes responses after a set time. The following");
    expect(responsesOnly).not.toContain("archives surveys");
    expect(surveysOnly).toContain("Acme automatically archives surveys");
    expect(surveysOnly).not.toContain("deletes responses");
    expect(both).toContain("deletes responses after a set time and archives surveys");
  });
});

describe("SSO sign-in hint", () => {
  test("names every provider the account signs in with and links to the login page", async () => {
    const html = await renderSsoSignInHintEmail({
      providerNames: ["Microsoft", "Acme SSO"],
      loginLink: "https://app.formbricks.com/auth/login",
      t,
    });

    expect(html).toContain(">Microsoft<");
    expect(html).toContain(">Acme SSO<");
    expect(html).toContain('href="https://app.formbricks.com/auth/login"');
  });

  test("sends the reader to their administrator, with no login button, when no provider is offered", async () => {
    const html = await renderSsoSignInHintEmail({
      providerNames: [],
      loginLink: "https://app.formbricks.com/auth/login",
      t,
    });

    expect(html).toContain("Contact your administrator to get access again.");
    expect(html).not.toContain("https://app.formbricks.com/auth/login");
    expect(html).not.toContain("You sign in with:");
  });
});

describe("verification email", () => {
  test("keeps the verification and resend links without promising a fixed expiry", async () => {
    const { verifyLink, verificationRequestLink } = exampleData.verificationEmail;
    const html = await renderVerificationEmail({ verifyLink, verificationRequestLink, t });

    expect(html).not.toContain("The link is valid for 24 hours.");
    expect(html).toContain(`href="${verifyLink}"`);
    expect(html).toContain(`href="${verificationRequestLink}"`);
  });
});

describe("legal footer", () => {
  test("renders imprint and privacy links only when the legal props are supplied", async () => {
    const withLegal = await renderVerificationEmail({
      ...exampleData.verificationEmail,
      ...legal,
      t,
    });
    const withoutLegal = await renderVerificationEmail({ ...exampleData.verificationEmail, t });

    expect(withLegal).toContain(legal.imprintUrl);
    expect(withLegal).toContain(legal.privacyUrl);
    expect(withLegal).toContain(legal.imprintAddress);
    // The links need readable labels, not the translation keys behind them.
    expect(withLegal).toContain(">Imprint<");
    expect(withLegal).toContain(">Privacy Policy<");
    expect(withoutLegal).not.toContain(legal.imprintUrl);
    expect(withoutLegal).not.toContain(legal.privacyUrl);
    expect(withoutLegal).not.toContain(legal.imprintAddress);
  });
});

describe("custom branding", () => {
  test("response-finished notification falls back to the Formbricks logo when no organization logo is set", async () => {
    const html = await renderResponseFinishedEmail({
      ...exampleData.responseFinishedEmail,
      elements: responseFinishedElements,
      t,
    });

    expect(html).toContain('data-testid="default-logo-image"');
    expect(html).not.toContain('data-testid="logo-image"');
  });

  test("response-finished notification renders the organization's custom logo when set", async () => {
    const customLogoUrl = "https://example.com/custom-logo.png";
    const html = await renderResponseFinishedEmail({
      ...exampleData.responseFinishedEmail,
      elements: responseFinishedElements,
      logoUrl: customLogoUrl,
      t,
    });

    expect(html).toContain('data-testid="logo-image"');
    expect(html).toContain(customLogoUrl);
    expect(html).not.toContain('data-testid="default-logo-image"');
  });
});

type TLogoRenderer = [string, (logo: { logoUrl?: string; hideLogo?: boolean }) => Promise<string>];

/** Team emails that had no logo prop before ENG-7916: they show the organization default kit's email logo. */
const teamEmailRenderers: TLogoRenderer[] = [
  ["renderInviteEmail", (logo) => renderInviteEmail({ ...exampleData.inviteEmail, ...logo, ...legal, t })],
  [
    "renderInviteAcceptedEmail",
    (logo) => renderInviteAcceptedEmail({ ...exampleData.inviteAcceptedEmail, ...logo, ...legal, t }),
  ],
  [
    "renderAttachmentExportReadyEmail",
    (logo) =>
      renderAttachmentExportReadyEmail({ ...exampleData.attachmentExportReadyEmail, ...logo, ...legal, t }),
  ],
  [
    "renderAttachmentExportFailedEmail",
    (logo) =>
      renderAttachmentExportFailedEmail({ ...exampleData.attachmentExportFailedEmail, ...logo, ...legal, t }),
  ],
  [
    "renderSurveyRetentionNoticeEmail",
    (logo) =>
      renderSurveyRetentionNoticeEmail({ ...exampleData.surveyRetentionNoticeEmail, ...logo, ...legal, t }),
  ],
  [
    "renderMemberRetentionNoticeEmail",
    (logo) =>
      renderMemberRetentionNoticeEmail({ ...exampleData.memberRetentionNoticeEmail, ...logo, ...legal, t }),
  ],
];

describe.each(teamEmailRenderers)("%s logo (ENG-7916)", (_name, renderEmail) => {
  test("renders the given logo instead of the Formbricks one", async () => {
    const html = await renderEmail({ logoUrl: "https://example.com/kit-email-logo.png" });

    expect(html).toContain('data-testid="logo-image"');
    expect(html).toContain("https://example.com/kit-email-logo.png");
    expect(html).not.toContain('data-testid="default-logo-image"');
  });

  test("keeps the sign-off and the Formbricks line with a logo of its own", async () => {
    const html = await renderEmail({ logoUrl: "https://example.com/kit-email-logo.png" });

    expect(html).toContain(t("emails.email_footer_text_1"));
    expect(html).toContain(t("emails.email_template_text_1"));
  });
});

describe("removed logo (ENG-545)", () => {
  // Every email that carries the organization's logo. With `hideLogo` it renders no logo at all —
  // neither the custom one nor the Formbricks fallback — and keeps the rest of the chrome.
  const logoCarryingRenderers: [
    string,
    (logo: { logoUrl?: string; hideLogo?: boolean }) => Promise<string>,
  ][] = [
    [
      "renderLinkSurveyEmail",
      (logo) => renderLinkSurveyEmail({ ...exampleData.linkSurveyEmail, logoUrl: "", ...logo, ...legal, t }),
    ],
    [
      "renderEmbedSurveyPreviewEmail",
      (logo) =>
        renderEmbedSurveyPreviewEmail({ ...exampleData.embedSurveyPreviewEmail, ...logo, ...legal, t }),
    ],
    [
      "renderResponseFinishedEmail",
      (logo) =>
        renderResponseFinishedEmail({
          ...exampleData.responseFinishedEmail,
          elements: responseFinishedElements,
          ...logo,
          ...legal,
          t,
        }),
    ],
    [
      "renderEmailCustomizationPreviewEmail",
      (logo) =>
        renderEmailCustomizationPreviewEmail({
          ...exampleData.emailCustomizationPreviewEmail,
          ...logo,
          ...legal,
          t,
        }),
    ],
    [
      "renderFollowUpEmail",
      (logo) => renderFollowUpEmail({ ...exampleData.followUpEmail, ...logo, ...legal, t }),
    ],
    // Team emails take the organization default kit's email logo (ENG-7916).
    ...teamEmailRenderers,
  ];

  describe.each(logoCarryingRenderers)("%s", (_name, renderEmail) => {
    test("renders no logo when the organization removed it", async () => {
      const html = await renderEmail({ hideLogo: true });

      expect(html).not.toContain('data-testid="default-logo-image"');
      expect(html).not.toContain('data-testid="logo-image"');
      expect(html).not.toContain("logo-transparent.png");
      expect(html).toContain(t("emails.email_template_text_1"));
    });

    test("ignores a stale logo URL when the logo is removed", async () => {
      const html = await renderEmail({ hideLogo: true, logoUrl: "https://example.com/custom-logo.png" });

      expect(html).not.toContain("https://example.com/custom-logo.png");
      expect(html).not.toContain('data-testid="logo-image"');
    });

    test("still falls back to the Formbricks logo when the setting was never touched", async () => {
      const html = await renderEmail({});

      expect(html).toContain('data-testid="default-logo-image"');
    });
  });
});

describe("logo centering (ENG-2438)", () => {
  // Outlook's Word rendering engine implements neither `margin: auto` nor `rem` units, so the
  // logo's own `mx-auto` / `w-60` classes buy it nothing there: it lands left-aligned at its
  // natural size. Centering has to come from the wrapping cell's `align` attribute, and the
  // width from the image's `width` attribute, both of which Word does honor. These assert the
  // rendered markup rather than the classes, because the classes were already "correct".
  const logoCell = (html: string, testId: string): string => {
    const cell = new RegExp(
      `<td\\b[^>]*>(?:\\s*<a\\b[^>]*>)?\\s*<img\\b[^>]*data-testid="${testId}"[^>]*>`,
      "u"
    ).exec(html);
    if (!cell) throw new Error(`no <td> directly wrapping [data-testid="${testId}"]`);
    return cell[0];
  };

  test("the default logo sits in a center-aligned cell and carries a pixel width", async () => {
    const html = await renderEmailCustomizationPreviewEmail({
      ...exampleData.emailCustomizationPreviewEmail,
      logoUrl: undefined,
      ...legal,
      t,
    });
    const cell = logoCell(html, "default-logo-image");

    expect(cell).toContain('align="center"');
    expect(cell).toContain('width="240"');
    // The attribute mirrors `w-60`; if the class moves and the constant does not, Outlook
    // silently goes back to rendering the logo at its natural size.
    expect(cell).toContain("width:15rem");
    // The modern-client centering path must survive alongside it.
    expect(cell).toContain("margin-left:auto");
  });

  test("a custom logo sits in a center-aligned cell and carries a pixel width", async () => {
    const html = await renderEmailCustomizationPreviewEmail({
      ...exampleData.emailCustomizationPreviewEmail,
      logoUrl: "https://example.com/custom-logo.png",
      ...legal,
      t,
    });
    const cell = logoCell(html, "logo-image");

    expect(cell).toContain('align="center"');
    expect(cell).toContain('width="320"');
    expect(cell).toContain("width:20rem"); // mirrors `w-80`, see above
    expect(cell).toContain("margin-left:auto");
  });

  test("the centered logo cell is part of the shared chrome, not one email", async () => {
    const html = await renderInviteEmail({ ...exampleData.inviteEmail, ...legal, t });

    expect(logoCell(html, "default-logo-image")).toContain('align="center"');
  });
});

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

describe("respondent email in the Formbricks look, its kit's style switched off for survey emails", () => {
  // A kit can keep its survey's follow-ups and verification email in the classic look (ADR 0098 update); the
  // organization's respondent-email branding switch (ADR 0097) still decides the Formbricks line there.
  const classicRenderers: [string, (props: { showFormbricksBranding?: boolean }) => Promise<string>][] = [
    [
      "renderFollowUpEmail",
      (props) => renderFollowUpEmail({ ...exampleData.followUpEmail, ...props, ...legal, t }),
    ],
    [
      "renderLinkSurveyEmail",
      (props) =>
        renderLinkSurveyEmail({ ...exampleData.linkSurveyEmail, logoUrl: "", ...props, ...legal, t }),
    ],
  ];

  describe.each(classicRenderers)("%s", (_name, renderEmail) => {
    test("drops the Formbricks line when the organization switched it off, and keeps the legal lines", async () => {
      const html = await renderEmail({ showFormbricksBranding: false });

      expect(html).not.toContain(t("emails.email_template_text_1"));
      expect(html).toContain(legal.imprintAddress);
      expect(html).toContain("Jost");
    });

    test("shows the Formbricks line by default", async () => {
      expect(await renderEmail({})).toContain(t("emails.email_template_text_1"));
      expect(await renderEmail({ showFormbricksBranding: true })).toContain(
        t("emails.email_template_text_1")
      );
    });
  });

  test("the verification email keeps its Formbricks Team sign-off", async () => {
    const html = await renderLinkSurveyEmail({
      ...exampleData.linkSurveyEmail,
      logoUrl: "",
      showFormbricksBranding: false,
      ...legal,
      t,
    });

    expect(html).toContain(t("emails.email_footer_text_2"));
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

  test("puts the kit's footer text first, then the Formbricks line, then the legal lines, in Canvas text", async () => {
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

  test("puts the footer's links and the legal links in Brand", async () => {
    const html = await followUp();

    expect(html).toContain('<a href="https://acme.example.com" style="color:#e11d48">');
    expect(styleAround(html, ">Imprint<")).toContain("color:#e11d48");
    expect(styleAround(html, ">Privacy Policy<")).toContain("color:#e11d48");
  });

  test("drops the Formbricks line when the organization switched it off", async () => {
    const html = await followUp({ showFormbricksBranding: false });

    expect(html).not.toContain(t("emails.email_template_text_1"));
    expect(html).toContain(legal.imprintAddress);
  });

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
