import { describe, expect, test } from "vitest";
import { WORKFLOW_RENDER_LIMITS } from "../types/limits";
import type { TWorkflowRunContext } from "./context";
import {
  WORKFLOW_EMAIL_VALUE_BOUNDARY,
  findWorkflowEmailLinkTargets,
  getWorkflowEmailLinkTargetKind,
  hasInvalidWorkflowEmailLinkTarget,
  renderWorkflowEmailBody,
} from "./email-body";
import { WORKFLOW_TRUNCATION_MARKER, createWorkflowTextBudget } from "./insert";

const INVITE_LINK = "https://forms.example.com/i/AbCdEfGhIjKlMnOpQrStUv?lang=de&source=crm";
// As it goes into the body before the email's cleaner decodes it: escaped, `:` too (ENG-7941).
const INVITE_LINK_HTML = "https&colon;//forms.example.com/i/AbCdEfGhIjKlMnOpQrStUv?lang=de&amp;source=crm";

const context: TWorkflowRunContext = {
  payload: { html: "<b>bold</b>", redirect: "https://evil.example.com" },
  response: { data: { q1: "Yes" } },
  steps: {
    invite: { surveyInviteLink: INVITE_LINK, surveyInviteId: "inv1", contactId: null, isNewInvite: true },
  },
};

const token = (path: string, fallback = "") => `#recall:${path}/fallback:${fallback}#`;
const linkToken = token("steps.invite.surveyInviteLink");

describe("renderWorkflowEmailBody", () => {
  test("escapes inserted values as HTML and hands response tokens to survey recall", () => {
    expect(
      renderWorkflowEmailBody(`<p>${token("payload.html")} ${token("response.q1", "none")}</p>`, context)
    ).toBe(`<p>&lt;b&gt;bold&lt;/b&gt; ${token("q1", "none")}</p>`);
  });

  test("an invite link inserted with @ is sent as a clickable address", () => {
    expect(renderWorkflowEmailBody(`<p>Your survey: ${linkToken}</p>`, context)).toBe(
      `<p>Your survey: <a href="${INVITE_LINK_HTML}">${INVITE_LINK_HTML}</a></p>`
    );
  });

  test("an invite link as a link's target is filled in and the author's text is kept", () => {
    expect(
      renderWorkflowEmailBody(
        `<p><a href="${linkToken}" target="_blank" rel="noopener noreferrer">Start the survey</a></p>`,
        context
      )
    ).toBe(
      `<p><a href="${INVITE_LINK_HTML}" target="_blank" rel="noopener noreferrer">Start the survey</a></p>`
    );
  });

  test("fills whole invite and response targets without nesting anchors", () => {
    const responseLink = "https://example.com/response";
    const body = `<a title="a &amp; b"href='${linkToken}'>Start</a><a/href="${token("response.responseLink")}">View</a>`;
    expect(renderWorkflowEmailBody(body, context, { responseLink })).toBe(
      `<a title="a &amp; b"href='${INVITE_LINK_HTML}'>Start</a><a/href="https&colon;//example.com/response">View</a>`
    );
  });

  test("a single-quoted or unquoted target is filled in too", () => {
    expect(renderWorkflowEmailBody(`<a class='x' href='${linkToken}'>Go</a>`, context)).toBe(
      `<a class='x' href='${INVITE_LINK_HTML}'>Go</a>`
    );
    expect(renderWorkflowEmailBody(`<a href=${linkToken}>Go</a>`, context)).toBe(
      `<a href=${INVITE_LINK_HTML}>Go</a>`
    );
  });

  test("a target that is not exactly an invite link is never filled with a link of its own", () => {
    // Enable refuses these; if one runs anyway, a payload value goes in as escaped text, never markup.
    expect(renderWorkflowEmailBody(`<a href="${token("payload.redirect")}">Open</a>`, context)).toBe(
      '<a href="https&colon;//evil.example.com">Open</a>'
    );
    expect(renderWorkflowEmailBody(`<a href="x${linkToken}">Open</a>`, context)).toBe(
      `<a href="x${INVITE_LINK_HTML}">Open</a>`
    );
  });

  test("the response's link goes in as a link, from the link the runner built and never the run's data", () => {
    const responseLink = "https://app.example.com/workspaces/w1/surveys/s1/responses?responseId=r1&x=1";
    const responseLinkHtml =
      "https&colon;//app.example.com/workspaces/w1/surveys/s1/responses?responseId=r1&amp;x=1";
    const withForgedField: TWorkflowRunContext = {
      ...context,
      response: { data: { responseLink: "https://evil.example.com" } },
    };
    const linkToResponse = token("response.responseLink");
    expect(renderWorkflowEmailBody(`<p>${linkToResponse}</p>`, withForgedField, { responseLink })).toBe(
      `<p><a href="${responseLinkHtml}">${responseLinkHtml}</a></p>`
    );
    expect(
      renderWorkflowEmailBody(`<a href="${linkToResponse}">Open it</a>`, withForgedField, { responseLink })
    ).toBe(`<a href="${responseLinkHtml}">Open it</a>`);
  });

  test("a link that isn't there renders nothing, not an empty link", () => {
    expect(renderWorkflowEmailBody(`<p>${token("steps.gone.surveyInviteLink")}</p>`, context)).toBe(
      "<p></p>"
    );
  });
});

describe("renderWorkflowEmailBody never hands survey recall a token a value spells (ENG-7941)", () => {
  // A respondent's answer an HTTP step's endpoint reflected back, spelling a recall tag for another field.
  const reflected = token("email", "x");
  const reflectingContext: TWorkflowRunContext = {
    ...context,
    payload: { opener: "#recall:email/fallback:", closer: "#" },
    steps: { ...context.steps, http: { body: reflected, status: 200 } },
  };
  // A tag as survey recall reads one: its id is letters, digits, `_`, `-` and `.` (apps/web/lib/utils/recall.ts).
  const recallToken = /#recall:[\w.-]+\/fallback:[^#]*#/;

  test("a step's output that spells a recall tag goes in as text, not a tag", () => {
    const body = renderWorkflowEmailBody(`<p>${token("steps.http.body")}</p>`, reflectingContext);

    expect(body).not.toMatch(recallToken);
    expect(body).toBe("<p>&num;recall&colon;email/fallback&colon;x&num;</p>");
  });

  test("two values can't make a tag between them", () => {
    const body = renderWorkflowEmailBody(
      `<p>${token("payload.opener")}${token("payload.closer")}</p>`,
      reflectingContext
    );

    expect(body).not.toMatch(recallToken);
  });

  test("a value after the author's own # can't finish a tag, with an apostrophe or a later #", () => {
    const authorHash: TWorkflowRunContext = {
      ...context,
      payload: { apostrophe: "recall:email/fallback:x's", bare: "recall:email/fallback:x" },
    };

    for (const body of [
      `<p>Order #${token("payload.apostrophe")}</p>`,
      `<p>Order #${token("payload.bare")} and ticket #5</p>`,
    ]) {
      expect(renderWorkflowEmailBody(body, authorHash)).not.toMatch(recallToken);
    }
  });

  test("a value can't finish a tag the author's text around its token spells", () => {
    const bareValue: TWorkflowRunContext = {
      ...context,
      payload: { email: "email", tail: "ail", empty: "" },
      steps: { ...context.steps, http: { body: "email", status: 200 } },
    };

    for (const body of [
      `<p>#recall:${token("steps.http.body")}/fallback:x#</p>`,
      `<p>#recall:${token("payload.email")}/fallback:x#</p>`,
      `<p>#recall:em${token("payload.tail")}/fallback:x#</p>`,
      `<p>#recall:${token("payload.empty")}email/fallback:x#</p>`,
      `<p>#recall:${token("payload.missing", "email")}/fallback:x#</p>`,
    ]) {
      expect(renderWorkflowEmailBody(body, bareValue)).not.toMatch(recallToken);
    }
    expect(renderWorkflowEmailBody(`<p>#recall:${token("steps.http.body")}/fallback:x#</p>`, bareValue)).toBe(
      `<p>#recall:${WORKFLOW_EMAIL_VALUE_BOUNDARY}email/fallback:x#</p>`
    );
  });

  test("a value can't finish a head the author's text opens only partway, such as `#re`", () => {
    const partial: TWorkflowRunContext = {
      ...context,
      payload: { call: "call", all: "all" },
      steps: { ...context.steps, http: { body: "call", status: 200 } },
    };

    for (const body of [
      `<p>#re${token("steps.http.body")}:email/fallback:x#</p>`,
      `<p>#re${token("payload.call")}:email/fallback:x#</p>`,
      `<p>#rec${token("payload.all")}:email/fallback:x#</p>`,
      `<p>#${token("payload.missing", "recall")}:email/fallback:x#</p>`,
    ]) {
      expect(renderWorkflowEmailBody(body, partial)).not.toMatch(recallToken);
    }
    expect(renderWorkflowEmailBody(`<p>#re${token("steps.http.body")}:email/fallback:x#</p>`, partial)).toBe(
      `<p>#re${WORKFLOW_EMAIL_VALUE_BOUNDARY}call:email/fallback:x#</p>`
    );
  });

  test("a value can't finish a head an earlier value or a left-out link leaves open", () => {
    const max = WORKFLOW_RENDER_LIMITS.maxInsertedTextLength;
    const omitted: TWorkflowRunContext = {
      ...context,
      steps: {
        ...context.steps,
        http: { body: { filler: "f".repeat(max - 3), tail: "ail" }, status: 200 },
      },
    };

    // The filler leaves three characters: the invite link doesn't fit and is left out, the tail goes in.
    const afterOmittedLink = renderWorkflowEmailBody(
      `${token("steps.http.body.filler")}#recall:em${linkToken}${token("steps.http.body.tail")}/fallback:x#`,
      omitted
    );
    expect(afterOmittedLink).not.toMatch(recallToken);
    expect(afterOmittedLink).toBe(
      `${"f".repeat(max - 3)}#recall:em${WORKFLOW_EMAIL_VALUE_BOUNDARY}ail/fallback:x#`
    );

    const fromTwoValues = renderWorkflowEmailBody(
      `<p>#${token("payload.missing", "")}${token("steps.http.body.head")}${token("steps.http.body.rest")}:email/fallback:x#</p>`,
      { ...context, steps: { http: { body: { head: "re", rest: "call" }, status: 200 } } }
    );
    expect(fromTwoValues).not.toMatch(recallToken);
  });

  test("a value can't finish a tag after the author's id, such as `/` or the rest of `/fallback:`", () => {
    const afterId: TWorkflowRunContext = {
      ...context,
      payload: { slash: "/", back: "back", empty: "" },
      steps: { ...context.steps, http: { body: "/", status: 200 } },
    };

    for (const body of [
      `<p>#recall:email${token("steps.http.body")}fallback:x#</p>`,
      `<p>#recall:email${token("payload.slash")}fallback:x#</p>`,
      `<p>#recall:email/fall${token("payload.back")}:x#</p>`,
      `<p>#recall:email/fallback${token("payload.empty")}:x#</p>`,
    ]) {
      expect(renderWorkflowEmailBody(body, afterId)).not.toMatch(recallToken);
    }
    expect(
      renderWorkflowEmailBody(`<p>#recall:email${token("steps.http.body")}fallback:x#</p>`, afterId)
    ).toBe(`<p>#recall:email${WORKFLOW_EMAIL_VALUE_BOUNDARY}/fallback:x#</p>`);
    expect(renderWorkflowEmailBody(`<p>#recall:email/fall${token("payload.back")}:x#</p>`, afterId)).toBe(
      `<p>#recall:email/fall${WORKFLOW_EMAIL_VALUE_BOUNDARY}back:x#</p>`
    );
  });

  test("a value in a tag's fallback text goes in without a boundary", () => {
    const plain: TWorkflowRunContext = { ...context, payload: { name: "Ada" } };

    expect(renderWorkflowEmailBody(`<p>#recall:email/fallback:${token("payload.name")}#</p>`, plain)).toBe(
      "<p>#recall:email/fallback:Ada#</p>"
    );
  });

  test("a value whose first character doesn't go on with an open head goes in without a boundary", () => {
    const plain: TWorkflowRunContext = { ...context, payload: { name: "Ada" } };

    expect(renderWorkflowEmailBody(`<p>Order #${token("payload.name")}</p>`, plain)).toBe(
      "<p>Order #Ada</p>"
    );
  });

  test("a value away from an open tag goes in without a boundary", () => {
    const plain: TWorkflowRunContext = { ...context, payload: { name: "Ada" } };

    expect(
      renderWorkflowEmailBody(`<p>Hi ${token("payload.name")}, #recall: ${token("payload.name")}</p>`, plain)
    ).toBe("<p>Hi Ada, #recall: Ada</p>");
    expect(renderWorkflowEmailBody(`<p>${token("response.q1")}${token("payload.name")}</p>`, plain)).toBe(
      `<p>${token("q1")}Ada</p>`
    );
  });

  test("an escaped value holds neither # nor :, the characters a recall tag is made of", () => {
    const body = renderWorkflowEmailBody(`<p>${token("steps.http.body")}</p>`, reflectingContext);
    const value = body.slice("<p>".length, -"</p>".length);

    expect(value).not.toMatch(/[#:]/);
  });

  test("the author's own response tokens still reach survey recall", () => {
    expect(renderWorkflowEmailBody(`<p>${token("response.q1", "none")}</p>`, reflectingContext)).toBe(
      `<p>${token("q1", "none")}</p>`
    );
  });

  test("an invite link keeps its scheme and fragment, escaped", () => {
    const withFragment: TWorkflowRunContext = {
      ...context,
      steps: { invite: { ...context.steps.invite, surveyInviteLink: "https://forms.example.com/i/a#top" } },
    };
    expect(renderWorkflowEmailBody(`<p>${linkToken}</p>`, withFragment)).toBe(
      '<p><a href="https&colon;//forms.example.com/i/a&num;top">https&colon;//forms.example.com/i/a&num;top</a></p>'
    );
  });
});

describe("findWorkflowEmailLinkTargets", () => {
  test("finds each anchor's href value and where it stands", () => {
    const html = `<p><a href="${linkToken}">A</a> <A data-x="1" HREF='b'>B</A> <a>none</a> <abbr href="c">C</abbr></p>`;
    const targets = findWorkflowEmailLinkTargets(html);
    expect(targets.map((target) => target.value)).toEqual([linkToken, "b"]);
    for (const target of targets) expect(html.slice(target.start, target.end)).toBe(target.value);
  });

  test("only the first href counts, even when another attribute contains href text", () => {
    const html = `<a title='see href="text"' href="https://example.com/?a=1&amp;b=2" href="${token("payload.redirect")}">Go</a>`;
    const targets = findWorkflowEmailLinkTargets(html);
    expect(targets.map((target) => target.value)).toEqual(["https://example.com/?a=1&amp;b=2"]);
    expect(html.slice(targets[0].start, targets[0].end)).toBe(targets[0].value);
  });

  test("an anchor without its closing bracket ends the scan", () => {
    expect(findWorkflowEmailLinkTargets(`<a href="x"${"<a ".repeat(1000)}`)).toEqual([]);
  });
});

describe("getWorkflowEmailLinkTargetKind", () => {
  test("the response's link alone is a target; with text around it, it is another Variable", () => {
    expect(getWorkflowEmailLinkTargetKind(token("response.responseLink"))).toEqual({ kind: "responseLink" });
    expect(getWorkflowEmailLinkTargetKind(`${token("response.responseLink")}&x=1`)).toEqual({
      kind: "otherVariable",
    });
  });
});

describe("a link shown as a button (ENG-7920)", () => {
  const button = (href: string) => `<p><a data-button href="${href}">Start the survey</a></p>`;

  test("its target follows the link rule: a Create invite link or the response link, no other Variable", () => {
    expect(hasInvalidWorkflowEmailLinkTarget(button(linkToken))).toBe(false);
    expect(hasInvalidWorkflowEmailLinkTarget(button(token("response.responseLink")))).toBe(false);
    expect(hasInvalidWorkflowEmailLinkTarget(button("https://example.com"))).toBe(false);
    expect(hasInvalidWorkflowEmailLinkTarget(button(token("payload.redirect")))).toBe(true);
    expect(hasInvalidWorkflowEmailLinkTarget(button(`x${linkToken}`))).toBe(true);
  });

  test("it is sent with the link filled in and its marker kept", () => {
    expect(renderWorkflowEmailBody(button(linkToken), context)).toBe(button(INVITE_LINK_HTML));
  });
});

describe("renderWorkflowEmailBody budget (ENG-7940)", () => {
  test("a cut never splits the longest entity a value is escaped to (`&colon;`, ENG-7941)", () => {
    const colon: TWorkflowRunContext = { ...context, payload: { v: "ab:cd" } };
    const budget = createWorkflowTextBudget(8, { html: true });

    expect(renderWorkflowEmailBody(token("payload.v"), colon, { budget })).toBe(
      `ab${WORKFLOW_TRUNCATION_MARKER}`
    );
  });

  test("a long escaped value repeated many times stays within the budget, cut with the marker", () => {
    const max = WORKFLOW_RENDER_LIMITS.maxInsertedTextLength;
    const quotes: TWorkflowRunContext = {
      payload: { quotes: '"'.repeat(1024 * 1024) },
      response: { data: {} },
      steps: {},
    };

    const body = renderWorkflowEmailBody(token("payload.quotes").repeat(50), quotes);

    expect(body.length).toBeLessThanOrEqual(max + 50 * WORKFLOW_TRUNCATION_MARKER.length);
    expect(body.startsWith("&quot;".repeat(10))).toBe(true);
    expect(body).not.toMatch(/&[a-z#0-9]*…/);
  });

  test("an invite link past the budget is left out whole, never cut into a broken address", () => {
    const max = WORKFLOW_RENDER_LIMITS.maxInsertedTextLength;
    const full: TWorkflowRunContext = { ...context, payload: { filler: "a".repeat(max - 10) } };

    const body = renderWorkflowEmailBody(`${token("payload.filler")}${linkToken}`, full);

    expect(body).toBe("a".repeat(max - 10));
    expect(body).not.toContain("<a ");
  });

  test("a link left out spends nothing: a shorter value after it still goes in whole", () => {
    const max = WORKFLOW_RENDER_LIMITS.maxInsertedTextLength;
    const full: TWorkflowRunContext = { ...context, payload: { filler: "a".repeat(max - 10), name: "Ana" } };

    const body = renderWorkflowEmailBody(
      `${token("payload.filler")}${linkToken}${token("payload.name")}`,
      full
    );

    expect(body).toBe(`${"a".repeat(max - 10)}Ana`);
  });

  test("a link one character over what is left is left out, and its room stays for later values", () => {
    const max = WORKFLOW_RENDER_LIMITS.maxInsertedTextLength;
    const fillerLength = max - INVITE_LINK_HTML.length + 1;
    const full: TWorkflowRunContext = {
      ...context,
      payload: { filler: "a".repeat(fillerLength), name: "A" },
    };

    const body = renderWorkflowEmailBody(
      `${token("payload.filler")}${linkToken}${token("payload.name")}`,
      full
    );

    expect(body).toBe(`${"a".repeat(fillerLength)}A`);
  });

  test("a link that fits exactly goes in whole", () => {
    const max = WORKFLOW_RENDER_LIMITS.maxInsertedTextLength;
    const fillerLength = max - INVITE_LINK_HTML.length;
    const full: TWorkflowRunContext = { ...context, payload: { filler: "a".repeat(fillerLength) } };

    const body = renderWorkflowEmailBody(`${token("payload.filler")}${linkToken}`, full);

    expect(body).toBe(`${"a".repeat(fillerLength)}<a href="${INVITE_LINK_HTML}">${INVITE_LINK_HTML}</a>`);
  });

  test("a link left out marks the body as cut, so the step logs it", () => {
    const max = WORKFLOW_RENDER_LIMITS.maxInsertedTextLength;
    const full: TWorkflowRunContext = { ...context, payload: { filler: "a".repeat(max - 10) } };
    const budget = createWorkflowTextBudget(undefined, { html: true });

    renderWorkflowEmailBody(`${token("payload.filler")}${linkToken}`, full, { budget });

    expect(budget.isTruncated()).toBe(true);
  });

  test("response tokens are left for survey recall and cost nothing here", () => {
    expect(renderWorkflowEmailBody(token("response.q1").repeat(3), context)).toBe(
      "#recall:q1/fallback:#".repeat(3)
    );
  });
});
