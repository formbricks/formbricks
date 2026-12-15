import "server-only";
import sanitizeHtml from "sanitize-html";
import { z } from "zod";
import {
  ProcessedHiddenField,
  ProcessedResponseElement,
  ProcessedVariable,
  TResolvedEmailStyle,
  renderFollowUpEmail,
} from "@formbricks/email";
import { logger } from "@formbricks/logger";
import { labelEmbeddedFields } from "@formbricks/types/embedded-data-label";
import {
  getComputedEmbeddedFields,
  getIngestedEmbeddedFields,
} from "@formbricks/types/embedded-data-resolver";
import { TResponse } from "@formbricks/types/responses";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import { TUserLocale } from "@formbricks/types/user";
import { DEFAULT_LOCALE, IMPRINT_ADDRESS, IMPRINT_URL, PRIVACY_URL, TERMS_URL } from "@/lib/constants";
import { type TElementResponseMappingSurvey, getElementResponseMapping } from "@/lib/responses";
import { type TServerEmbeddedValuesSurvey, buildServerEmbeddedValues } from "@/lib/surveyLogic/utils";
import { RECALL_MAX_INSERTED_LENGTH, parseRecallInfoIntoHtml } from "@/lib/utils/recall";
import { getTranslate } from "@/lingodotdev/server";
import { displayEmbeddedValue } from "@/modules/embedded-data/lib/value-display";
import { resolveStorageUrl } from "@/modules/storage/utils";

const HEX_COLOR = /^#[\da-f]{6}$/i;

/**
 * Sanitize a recall-templated body the same way the survey Follow-Ups email does. Recall tags are
 * expanded against the response first, then only a narrow HTML allowlist survives — so
 * respondent-controlled recall values cannot inject markup or non-http(s) schemes.
 *
 * Recall values are escaped as they are substituted (`escapeValues`). The allowlist below legitimately
 * permits `<a href>` for author-written body HTML, so the sanitizer cannot tell that markup apart from
 * markup a respondent smuggled in through an open-text answer — without escaping, an anonymous
 * respondent could place an arbitrary clickable link into a Formbricks-branded email sent to the
 * survey owner.
 *
 * `ul`/`ol`/`li` are on the list because `sanitize-html` drops a disallowed tag but keeps its text:
 * without them the Body editor's list buttons produced items run together on one line, unnumbered.
 */
const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: ["p", "span", "b", "strong", "i", "em", "a", "br", "ul", "ol", "li"],
  allowedAttributes: {
    // `style` only ever holds what `styleEmailLink` writes: the author's is dropped before this check.
    // `data-button` marks a link the email shows as a button (ENG-7920).
    a: ["href", "rel", "target", "style", "data-button"],
    // Lexical numbers list items explicitly; keep both so an `<ol>` that starts at something other
    // than 1 keeps its numbering instead of restarting.
    ol: ["start"],
    li: ["value"],
    "*": ["dir", "class"],
  },
  // A second gate on the server-written style: a plain 6-digit hex color, nothing a URL can hide in, and a
  // canvas link's underline. A button's style is written after this gate (`writeEmailButtons`).
  allowedStyles: {
    a: { color: [HEX_COLOR], "text-decoration": [/^underline$/] },
  },
  // `mailto` too: the editors accept an email link, and a link that lost its target would still be painted
  // as a link or a button that does nothing.
  allowedSchemes: ["http", "https", "mailto"],
  allowedSchemesByTag: {
    a: ["http", "https", "mailto"],
  },
};

/**
 * What a survey-response email reads from a survey: the answers it maps and the embedded fields its body
 * recalls. A full `TSurvey` satisfies it, and so does the response pipeline's narrow survey (ENG-7960).
 */
export type TSurveyResponseEmailSurvey = TElementResponseMappingSurvey & TServerEmbeddedValuesSurvey;

/** What the link rule reads from a resolved email style. */
type TEmailLinkStyle = Pick<TResolvedEmailStyle, "brandColor" | "brandTextColor">;

/** A button's colors without an email style: `EmailButton`'s own black and white. */
const DEFAULT_BUTTON_COLORS: TEmailLinkStyle = { brandColor: "#000000", brandTextColor: "#ffffff" };

/** The colors a button is written in: the style's when both are plain hex colors, else the defaults. */
const getButtonColors = (emailStyle?: TEmailLinkStyle): TEmailLinkStyle =>
  emailStyle && HEX_COLOR.test(emailStyle.brandColor) && HEX_COLOR.test(emailStyle.brandTextColor)
    ? emailStyle
    : DEFAULT_BUTTON_COLORS;

/**
 * The one rule for `<a>` in an email body or the kit's footer text (ENG-7910). Links are raw HTML that the
 * layout's props never reach, so the server writes their inline style here, from the resolved email style:
 * `linkStyle` for a link (what it is depends on where the HTML sits); none yet for a link marked
 * `data-button` (ENG-7920), which {@link writeEmailButtons} styles as a whole. The author's `style` never
 * survives, styled or not; without a style a plain link carries none, as it always has.
 */
const styleEmailLink =
  (linkStyle: string | undefined): sanitizeHtml.Transformer =>
  (tagName, attribs) => {
    const { style: _authorStyle, "data-button": isButton, ...attributes } = attribs;
    if (isButton !== undefined) {
      // The marker first: `writeEmailButtons` finds a button by the tag's start.
      return { tagName, attribs: { "data-button": "", ...attributes } };
    }
    return { tagName, attribs: linkStyle ? { ...attributes, style: linkStyle } : attributes };
  };

/**
 * A button link in sanitized HTML: its attributes after the marker, and its content. `styleEmailLink` wrote
 * the marker first and no style (the sanitizer writes an empty attribute bare), no other allowed attribute
 * starts with that name, and sanitized text holds no `</a>`.
 */
const BUTTON_LINK = /<a data-button(?=[\s>])([^>]*)>([\s\S]*?)<\/a>/g;
const BUTTON_LINK_START = /<a data-button[\s>]/;
/** A paragraph in sanitized HTML: the sanitizer closes every one and never nests them. */
const PARAGRAPH = /<p(\s[^>]*)?>([\s\S]*?)<\/p>/g;

/**
 * The link's content inside the markup react-email's `Button` writes (`EmailButton`, the team emails'
 * button) at the same 12px by 24px padding, so both kinds of button look and click alike. Outlook on Windows
 * ignores padding on a link: the conditional comments widen the label with hair spaces and raise it, as
 * `Button` computes for that padding (3 spaces at 400% font width = 24px; 18pt raise = 24px vertically).
 */
const BUTTON_CONTENT_BEFORE =
  '<span><!--[if mso]><i style="mso-font-width:400%;mso-text-raise:18px" hidden>&#8202;&#8202;&#8202;</i><![endif]--></span>' +
  '<span style="max-width:100%;display:inline-block;line-height:120%;mso-padding-alt:0px;mso-text-raise:9px">';
const BUTTON_CONTENT_AFTER =
  '</span><span><!--[if mso]><i style="mso-font-width:400%" hidden>&#8202;&#8202;&#8202;&#8203;</i><![endif]--></span>';

/**
 * Wraps each button link in the markup email clients show as a button. The fill, padding and radius sit on
 * the link (`inline-block`), so the whole button is clickable, not only its label; the cell repeats the fill
 * for clients that ignore the link's. A paragraph holding a button becomes a `<div>`, since a table cannot
 * sit in a paragraph. Runs on sanitized HTML: the author cannot write a table or a style, so all of this
 * markup is the server's, in colors that are plain hex.
 */
const writeEmailButtons = (html: string, emailStyle?: TEmailLinkStyle): string => {
  if (!BUTTON_LINK_START.test(html)) return html;
  const { brandColor, brandTextColor } = getButtonColors(emailStyle);
  const linkStyle =
    "line-height:100%;text-decoration:none;display:inline-block;max-width:100%;mso-padding-alt:0px;" +
    `background-color:${brandColor};color:${brandTextColor};border-radius:6px;padding:12px 24px`;
  return html
    .replace(PARAGRAPH, (paragraph, attributes: string | undefined, content: string) =>
      BUTTON_LINK_START.test(content) ? `<div${attributes ?? ""}>${content}</div>` : paragraph
    )
    .replace(
      BUTTON_LINK,
      (_link, attributes: string, content: string) =>
        '<table role="presentation" border="0" cellpadding="0" cellspacing="0" style="margin:16px 0"><tr>' +
        `<td align="center" bgcolor="${brandColor}" style="border-radius:6px">` +
        `<a data-button${attributes} style="${linkStyle}">` +
        `${BUTTON_CONTENT_BEFORE}${content}${BUTTON_CONTENT_AFTER}</a></td></tr></table>`
    );
};

const cleanEmailHtml = (html: string, linkStyle: string | undefined, emailStyle?: TEmailLinkStyle): string =>
  writeEmailButtons(
    sanitizeHtml(html, { ...SANITIZE_OPTIONS, transformTags: { a: styleEmailLink(linkStyle) } }),
    emailStyle
  );

/**
 * Cleans author HTML that sits on the card (a Send email or follow-up body): only a narrow allowlist
 * survives, links wear Brand ({@link styleEmailLink}; the kit's contrast check measures Brand on the card),
 * and a link marked as a button is sent as one ({@link writeEmailButtons}). Recall expansion, if any,
 * happens before.
 */
export const sanitizeEmailHtml = (html: string, emailStyle?: TEmailLinkStyle): string =>
  cleanEmailHtml(html, emailStyle && `color:${emailStyle.brandColor}`, emailStyle);

/**
 * Cleans author HTML that sits on the canvas, outside the card (a kit's footer text), as
 * {@link sanitizeEmailHtml} does, except that links wear Canvas text, underlined (ENG-7912). Brand is only
 * measured against the card and can vanish on a canvas close to it; Canvas text is measured against the
 * canvas. The underline tells a link from the text around it, now that both share a color.
 */
export const sanitizeEmailCanvasHtml = (
  html: string,
  emailStyle: TEmailLinkStyle & Pick<TResolvedEmailStyle, "canvasTextColor">
): string =>
  cleanEmailHtml(html, `color:${emailStyle.canvasTextColor};text-decoration:underline`, emailStyle);

/**
 * An email body with its recall tokens filled in, values HTML-escaped. A body that recalls more than the
 * recall budget gets the rest cut with a marker (ENG-7940), and a warning says so; it never names a value.
 */
const recallIntoEmailHtml = (
  body: string,
  values: Parameters<typeof parseRecallInfoIntoHtml>[1],
  variables: Parameters<typeof parseRecallInfoIntoHtml>[2],
  locale: string,
  surveyId?: string
): string => {
  const { html, truncated } = parseRecallInfoIntoHtml(body, values, variables, locale);
  if (truncated) {
    logger.warn(
      { surveyId, limit: RECALL_MAX_INSERTED_LENGTH, bodyLength: body.length },
      "Recalled values in an email were cut at the recall limit"
    );
  }
  return html;
};

const sanitizeBody = (
  body: string,
  survey: TSurveyResponseEmailSurvey,
  response: TResponse,
  locale?: TUserLocale,
  workflowValues: Record<string, string | number> = {},
  emailStyle?: TEmailLinkStyle
): string =>
  sanitizeEmailHtml(
    // Pass the resolved locale rather than letting it default to "en-US": recall values include date
    // answers, which parseRecallInfo formats per locale, so defaulting would render US dates in an
    // otherwise correctly localized email.
    recallIntoEmailHtml(
      body,
      // ENG-2538: the survey's readable reserved values merged under the answers, so a body
      // recalling `country` or `durationSeconds` resolves instead of rendering its fallback. The
      // values are escaped as they are substituted, exactly like an answer. A workflow's own values
      // (`responseLink`, `contactId`) sit under them, so a survey field of the same name wins.
      { ...workflowValues, ...buildServerEmbeddedValues(response, survey) },
      response.variables,
      locale ?? DEFAULT_LOCALE,
      response.surveyId
    ),
    emailStyle
  );

const buildResponseData = (
  survey: TSurveyResponseEmailSurvey,
  response: TResponse,
  attachResponseData: boolean
): ProcessedResponseElement[] => {
  if (!attachResponseData) return [];

  return getElementResponseMapping(survey, response).map((e) => {
    // Resolve relative storage URLs to absolute URLs for picture selection and file upload responses.
    if (
      (e.type === TSurveyElementTypeEnum.PictureSelection || e.type === TSurveyElementTypeEnum.FileUpload) &&
      Array.isArray(e.response)
    ) {
      return {
        element: e.element,
        response: e.response.map((url) => resolveStorageUrl(url)),
        type: e.type,
      };
    }
    return {
      element: e.element,
      response: e.response,
      type: e.type,
    };
  });
};

const buildVariables = (
  survey: TSurveyResponseEmailSurvey,
  response: TResponse,
  attachResponseData: boolean,
  includeVariables: boolean
): ProcessedVariable[] => {
  if (!attachResponseData || !includeVariables) return [];

  // ENG-1837: definitions from the EmbeddedData tables; the value read stays the raw response slot,
  // so a response that never captured this field is filtered out rather than shown its default. A
  // true/false field (ENG-6973) reads `true` / `false`, as the exports write it.
  return getComputedEmbeddedFields(survey).flatMap(({ field, link }) => {
    const variableResponse = response.variables[link.storageKey];
    if (variableResponse === undefined) return [];
    return [
      {
        id: link.storageKey,
        name: field.name,
        type: field.dataType === "number" ? ("number" as const) : ("text" as const),
        value: typeof variableResponse === "boolean" ? String(variableResponse) : variableResponse,
      },
    ];
  });
};

const buildHiddenFields = (
  survey: TSurveyResponseEmailSurvey,
  response: TResponse,
  attachResponseData: boolean,
  includeHiddenFields: boolean
): ProcessedHiddenField[] => {
  if (!attachResponseData || !includeHiddenFields) return [];

  // ENG-3233: shown by name, read by storage key. `id` stays the storage key — it is the React key
  // in the template, and only the key is unique per survey.
  //
  // ENG-3266: the same widening as the analysis surfaces — a `number` field stores a JSON number,
  // which the old `typeof === "string"` gate dropped, so a follow-up email omitted a row the export
  // wrote. Read once and flat-map rather than filter-then-map: reading the slot twice is what made
  // the `as string` cast necessary, and the cast is what let the two reads drift apart.
  return labelEmbeddedFields(getIngestedEmbeddedFields(survey)).flatMap(({ link, label }) => {
    const value = displayEmbeddedValue(response.data[link.storageKey]);
    if (!value) return [];
    return [{ id: link.storageKey, name: label, value }];
  });
};

/**
 * Builds the branded HTML for a survey-response email (Follow-Ups template): recall-expanded +
 * sanitized body, plus the optional response-data / variables / hidden-fields blocks. Pure of any
 * transport concern — the caller performs the actual send. Shared by survey Follow-Ups and the
 * workflow `send_email` action so both render identically.
 */
export const buildSurveyResponseEmailHtml = async ({
  body,
  survey,
  response,
  attachResponseData,
  includeVariables = false,
  includeHiddenFields = false,
  logoUrl,
  hideLogo = false,
  emailStyle,
  locale,
  workflowValues,
}: {
  body: string;
  survey: TSurveyResponseEmailSurvey;
  response: TResponse;
  attachResponseData: boolean;
  includeVariables?: boolean;
  includeHiddenFields?: boolean;
  logoUrl?: string;
  /** The organization removed its logo: the email shows none. */
  hideLogo?: boolean;
  /** The kit's look (`resolveEmailStyle`). It decides the logo, so `logoUrl` and `hideLogo` are then ignored. */
  emailStyle?: TResolvedEmailStyle;
  locale?: TUserLocale;
  /**
   * Values a workflow run reads that the survey itself doesn't have (`responseLink`, and `contactId`
   * with the contacts licence), so a Send email body recalling them doesn't render its fallback.
   */
  workflowValues?: Record<string, string | number>;
}): Promise<string> => {
  // Worker context (no request scope) — pass explicit locale to skip headers()/cookies().
  // Falls back to DEFAULT_LOCALE when the respondent locale wasn't captured at submission.
  const t = await getTranslate(locale ?? DEFAULT_LOCALE);

  return renderFollowUpEmail({
    body: sanitizeBody(body, survey, response, locale, workflowValues, emailStyle),
    responseData: buildResponseData(survey, response, attachResponseData),
    variables: buildVariables(survey, response, attachResponseData, includeVariables),
    hiddenFields: buildHiddenFields(survey, response, attachResponseData, includeHiddenFields),
    // The whitelabel logo is stored as a relative `/storage/...` path, which an email client cannot
    // resolve — it has no origin to resolve against, so the `<img>` renders broken. Resolve it to an
    // absolute URL here, exactly like every other email sender does (see `@/modules/email`).
    logoUrl: logoUrl ? resolveStorageUrl(logoUrl) : undefined,
    hideLogo,
    emailStyle,
    t,
    privacyUrl: PRIVACY_URL || undefined,
    termsUrl: TERMS_URL || undefined,
    imprintUrl: IMPRINT_URL || undefined,
    imprintAddress: IMPRINT_ADDRESS || undefined,
  });
};

/**
 * The same branded email for a workflow run that has no survey response (a Webhook run). The body is
 * sanitized exactly like {@link buildSurveyResponseEmailHtml}; a survey-answer recall token has no
 * response to read, so it renders its fallback, and there are no response-data blocks.
 *
 * With an `emailStyle` it is also the email a preview shows (a kit's sample email, a step's Preview): the
 * same HTML a send produces from that style and body.
 */
export const buildWorkflowEmailHtml = async ({
  body,
  logoUrl,
  hideLogo = false,
  emailStyle,
  locale,
}: {
  body: string;
  logoUrl?: string;
  /** The organization removed its logo: the email shows none. */
  hideLogo?: boolean;
  /** The kit's look (`resolveEmailStyle`). It decides the logo, so `logoUrl` and `hideLogo` are then ignored. */
  emailStyle?: TResolvedEmailStyle;
  locale?: TUserLocale;
}): Promise<string> => {
  const resolvedLocale = locale ?? DEFAULT_LOCALE;
  const t = await getTranslate(resolvedLocale);

  return renderFollowUpEmail({
    body: sanitizeEmailHtml(recallIntoEmailHtml(body, {}, {}, resolvedLocale), emailStyle),
    responseData: [],
    variables: [],
    hiddenFields: [],
    logoUrl: logoUrl ? resolveStorageUrl(logoUrl) : undefined,
    hideLogo,
    emailStyle,
    t,
    privacyUrl: PRIVACY_URL || undefined,
    termsUrl: TERMS_URL || undefined,
    imprintUrl: IMPRINT_URL || undefined,
    imprintAddress: IMPRINT_ADDRESS || undefined,
  });
};

/** Outcome of resolving a `to` value (literal email or question/hidden-field id) against a response. */
export type ResolveRecipientResult = { ok: true; email: string } | { ok: false; error: string };

/**
 * Resolves an email recipient from a `to` value the same way survey Follow-Ups do:
 *  - if `to` is itself a valid email, use it directly (teammate/user address);
 *  - otherwise treat `to` as a question / hidden-field id and read `response.data[to]`:
 *      - a string is parsed as an email,
 *      - an array (contact-info element) uses index `[2]` as the email,
 *  - anything missing/invalid returns `{ ok: false }` with a clear reason.
 */
export const resolveResponseRecipient = (to: string, response: TResponse): ResolveRecipientResult => {
  const parsedEmailTo = z.email().safeParse(to);
  if (parsedEmailTo.success) {
    return { ok: true, email: parsedEmailTo.data };
  }

  const toValueFromResponse = response.data[to];
  if (!toValueFromResponse) {
    return { ok: false, error: "Recipient value not found in response data" };
  }

  if (typeof toValueFromResponse === "string") {
    const parsedResult = z.email().safeParse(toValueFromResponse);
    if (parsedResult.success) {
      return { ok: true, email: parsedResult.data };
    }
    return { ok: false, error: "Resolved email recipient is not a valid address" };
  }

  if (Array.isArray(toValueFromResponse)) {
    const emailAddress = toValueFromResponse[2];
    if (!emailAddress) {
      return { ok: false, error: "Email address not found in response data" };
    }
    const parsedResult = z.email().safeParse(emailAddress);
    if (parsedResult.success) {
      return { ok: true, email: parsedResult.data };
    }
    return { ok: false, error: "Resolved email recipient is not a valid address" };
  }

  return { ok: false, error: "Resolved email recipient is not a valid address" };
};
