import { describe, expect, test } from "vitest";
import { WORKFLOW_EMAIL_PREVIEW_SAMPLE_LINK, toWorkflowEmailPreviewContent } from "./email-preview-content";

const preview = (content: { subject?: string; body?: string }, labels: Record<string, string> = {}) =>
  toWorkflowEmailPreviewContent({
    subject: content.subject ?? "",
    body: content.body ?? "",
    labels: new Map(Object.entries(labels)),
    inviteLinkLabel: "Survey invite link",
  });

describe("toWorkflowEmailPreviewContent (ENG-7915)", () => {
  test("Variables and survey answers show as their names in brackets, in the subject and the body", () => {
    const { subject, body } = preview(
      {
        subject: "Order #recall:payload.order.id/fallback:# for #recall:response.q1/fallback:#",
        body: "<p>Hi #recall:q1/fallback:there#, your plan is #recall:response.plan/fallback:#.</p>",
      },
      { q1: "First name", "response.q1": "First name", "payload.order.id": "Order ID" }
    );

    expect(subject).toBe("Order [Order ID] for [First name]");
    // Without a name from the editor, the Variable's path without its source stands in.
    expect(body).toBe("<p>Hi [First name], your plan is [plan].</p>");
  });

  test("an invite link inserted as text is a sample link labelled as the invite link", () => {
    const { body } = preview({
      body: "<p>Start here: #recall:steps.invite.surveyInviteLink/fallback:#</p>",
    });

    expect(body).toBe(
      `<p>Start here: <a href="${WORKFLOW_EMAIL_PREVIEW_SAMPLE_LINK}">Survey invite link</a></p>`
    );
  });

  test("a link or button to the invite link or the response keeps the author's text and points to a sample address", () => {
    const { body } = preview({
      body:
        '<p><a data-button href="#recall:steps.invite.surveyInviteLink/fallback:#">Start the survey</a> ' +
        '<a href="#recall:response.responseLink/fallback:#">Open it</a></p>',
    });

    expect(body).toBe(
      `<p><a data-button href="${WORKFLOW_EMAIL_PREVIEW_SAMPLE_LINK}">Start the survey</a> ` +
        `<a href="${WORKFLOW_EMAIL_PREVIEW_SAMPLE_LINK}">Open it</a></p>`
    );
  });

  test("a subject token that is a survey answer's bare id stays as written, as the sent subject keeps it", () => {
    const { subject } = preview({ subject: "Hi #recall:q1/fallback:there#" }, { q1: "First name" });

    expect(subject).toBe("Hi #recall:q1/fallback:there#");
  });

  test("a name the editor sends goes in as text, never as markup", () => {
    const { subject, body } = preview(
      { subject: "#recall:response.q1/fallback:#", body: "<p>#recall:q1/fallback:#</p>" },
      { q1: '<img src=x onerror="alert(1)">', "response.q1": '<img src=x onerror="alert(1)">' }
    );

    expect(body).toBe("<p>[&lt;img src=x onerror=&quot;alert(1)&quot;&gt;]</p>");
    expect(subject).toBe('[<img src=x onerror="alert(1)">]');
  });

  test("text without tokens is left as it is", () => {
    expect(preview({ subject: "Thanks", body: "<p>Thanks, #1 fan</p>" })).toEqual({
      subject: "Thanks",
      body: "<p>Thanks, #1 fan</p>",
    });
  });
});
