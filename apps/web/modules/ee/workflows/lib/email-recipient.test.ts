import { describe, expect, test } from "vitest";
import {
  fromRecipientSelectValue,
  getPreviewRecipient,
  getRecipientVariableOptions,
  toRecipientSelectValue,
} from "./email-recipient";

describe("the Preview's To row (ENG-7915)", () => {
  const options = [
    { type: "openTextElement" as const, id: "q_email", label: "Your email" },
    { type: "user" as const, id: "jane@example.com", label: "Jane" },
    { type: "verifiedEmail" as const, id: "verifiedEmail", label: "Verified Email" },
  ];

  test("an address shows as it is; a survey field or a Variable as its name in brackets, never an answer", () => {
    expect(getPreviewRecipient("jane@example.com", options)).toBe("jane@example.com");
    expect(getPreviewRecipient("q_email", options)).toBe("[Your email]");
    expect(getPreviewRecipient("verifiedEmail", options)).toBe("[Verified Email]");
    expect(getPreviewRecipient({ type: "variable", ref: "payload.customer.email" }, options)).toBe(
      "[customer.email]"
    );
  });
});

describe("recipient select value", () => {
  test("keeps a literal or survey-field recipient as it is", () => {
    expect(toRecipientSelectValue("jane@example.com")).toBe("jane@example.com");
    expect(fromRecipientSelectValue("jane@example.com")).toBe("jane@example.com");
  });

  test("round-trips a Variable recipient", () => {
    const to = { type: "variable" as const, ref: "payload.customer.email" };
    expect(toRecipientSelectValue(to)).toBe("variable:payload.customer.email");
    expect(fromRecipientSelectValue(toRecipientSelectValue(to))).toEqual(to);
  });
});

describe("getRecipientVariableOptions", () => {
  const groups = [
    {
      kind: "payload" as const,
      hasSample: true,
      truncated: false,
      options: [
        {
          path: "payload.customer.email",
          label: "customer.email",
          typeHint: "text" as const,
          isPickable: true,
        },
        {
          path: "payload.handle_time_sec",
          label: "handle_time_sec",
          typeHint: "number" as const,
          isPickable: true,
        },
        { path: "payload.emails", label: "emails", typeHint: "list" as const, isPickable: false },
      ],
    },
    {
      kind: "response" as const,
      section: "questions" as const,
      options: [{ path: "response.q1", label: "Q1", typeHint: "text" as const, isPickable: true }],
    },
  ];

  test("offers the text Variables of the payload, under the payload's heading", () => {
    expect(getRecipientVariableOptions(groups, "")).toEqual([
      { group: groups[0], options: [{ value: "variable:payload.customer.email", label: "@customer.email" }] },
    ]);
  });

  test("keeps the current Variable listed in its group when the sample no longer has it", () => {
    expect(getRecipientVariableOptions(groups, { type: "variable", ref: "payload.contact.email" })).toEqual([
      {
        group: groups[0],
        options: [
          { value: "variable:payload.customer.email", label: "@customer.email" },
          { value: "variable:payload.contact.email", label: "@contact.email" },
        ],
      },
    ]);
  });

  test("lists an earlier step's Variables under that step, not under the payload (#10349 review)", () => {
    const inviteGroup = {
      kind: "step" as const,
      stepId: "invite",
      stepType: "create_invite" as const,
      stepLabel: "Invite",
      options: [
        {
          path: "steps.invite.surveyInviteLink",
          label: "Survey invite link",
          typeHint: "text" as const,
          isPickable: true,
        },
        {
          path: "steps.invite.isNewInvite",
          label: "Is new invite",
          typeHint: "boolean" as const,
          isPickable: true,
        },
      ],
    };
    expect(getRecipientVariableOptions([inviteGroup], "")).toEqual([
      {
        group: inviteGroup,
        options: [{ value: "variable:steps.invite.surveyInviteLink", label: "@Survey invite link" }],
      },
    ]);
  });
});
