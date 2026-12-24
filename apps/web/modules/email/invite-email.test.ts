import { beforeEach, describe, expect, test, vi } from "vitest";
import { sendInviteAcceptedEmail, sendInviteMemberEmail } from "./index";

const mocks = vi.hoisted(() => ({
  getOrganization: vi.fn(),
  renderInviteEmail: vi.fn(() => Promise.resolve("html")),
  renderInviteAcceptedEmail: vi.fn(() => Promise.resolve("html")),
  sendEmail: vi.fn(),
}));

vi.mock("@/modules/email/lib/send-email", () => ({ sendEmail: mocks.sendEmail }));
vi.mock("@/lingodotdev/server", () => ({
  getTranslate: () =>
    Promise.resolve((key: string, values?: Record<string, string>) => {
      if (key === "common.anonymous") return "Anonymous";
      return values ? `${key} ${JSON.stringify(values)}` : key;
    }),
}));
vi.mock("@/lib/jwt", () => ({
  createToken: () => "token",
  createEmailToken: () => "token",
  createEmailChangeToken: () => "token",
  createInviteToken: () => "token",
  createTokenForLinkSurvey: () => "token",
}));
vi.mock("@/lib/organization/service", () => ({
  getOrganization: mocks.getOrganization,
}));
vi.mock("@/lib/responses", () => ({ getElementResponseMapping: () => [] }));
vi.mock("@/modules/email/lib/survey-response-email", () => ({
  buildSurveyResponseEmailHtml: () => Promise.resolve("<p>Body</p>"),
}));
vi.mock("@formbricks/email", () => ({
  renderInviteEmail: mocks.renderInviteEmail,
  renderInviteAcceptedEmail: mocks.renderInviteAcceptedEmail,
}));

const renderedNames = () => {
  const [args] = mocks.renderInviteEmail.mock.calls.at(-1) as unknown as [
    { inviterName: string; inviteeName: string },
  ];
  return { inviterName: args.inviterName, inviteeName: args.inviteeName };
};

describe("sendInviteMemberEmail display names", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOrganization.mockResolvedValue({ id: "organization", name: "Northwind" });
  });

  test("passes an ordinary inviter and invitee name through unchanged", async () => {
    await sendInviteMemberEmail("invite", "to@example.com", "Anna Müller", "Ben", "organization");

    expect(renderedNames()).toEqual({ inviterName: "Anna Müller", inviteeName: "Ben" });
  });

  test("strips links from the inviter name and bounds its length", async () => {
    await sendInviteMemberEmail(
      "invite",
      "to@example.com",
      `Win now https://spam.example/claim ${"x".repeat(200)}`,
      "",
      "organization"
    );

    const { inviterName, inviteeName } = renderedNames();
    expect(inviterName).not.toContain("https://");
    expect(Array.from(inviterName).length).toBeLessThanOrEqual(60);
    expect(inviteeName).toBe("");
  });

  test("uses the translated anonymous label when the inviter name has nothing displayable", async () => {
    await sendInviteMemberEmail("invite", "to@example.com", "https://spam.example", "", "organization");

    expect(renderedNames().inviterName).toBe("Anonymous");
  });
});

describe("organization name in the invite emails", () => {
  const senders = [
    {
      name: "invite",
      send: () => sendInviteMemberEmail("invite", "to@example.com", "Ada", "Ben", "organization"),
      render: mocks.renderInviteEmail,
      subjectKey: "emails.invite_member_email_subject",
      person: { inviterName: "Ada" },
    },
    {
      name: "invite accepted",
      send: () => sendInviteAcceptedEmail("Ada", "Ben", "to@example.com", "en-US", "user", "organization"),
      render: mocks.renderInviteAcceptedEmail,
      subjectKey: "emails.invite_accepted_email_subject",
      person: { inviteeName: "Ben" },
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  test.each(senders)("the $name email names it in the subject and the text", async (sender) => {
    mocks.getOrganization.mockResolvedValue({ id: "organization", name: "Northwind https://spam.example" });
    await sender.send();

    expect(mocks.getOrganization).toHaveBeenCalledExactlyOnceWith("organization");
    expect(sender.render).toHaveBeenCalledWith(expect.objectContaining({ organizationName: "Northwind" }));
    const values = JSON.stringify({ ...sender.person, organizationName: "Northwind" });
    expect(mocks.sendEmail).toHaveBeenCalledWith(
      expect.objectContaining({ subject: `${sender.subjectKey}_with_organization ${values}` })
    );
  });

  // A name that is only a domain is stripped like any other link, so the email falls back to not naming it.
  test.each(senders)("the $name email leaves out a name with nothing displayable", async (sender) => {
    mocks.getOrganization.mockResolvedValue({ id: "organization", name: "spam.example" });
    await sender.send();

    expect(sender.render).toHaveBeenCalledWith(expect.objectContaining({ organizationName: "" }));
    expect(mocks.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ subject: sender.subjectKey }));
  });

  test.each(senders)("the $name email still goes out when the name cannot be read", async (sender) => {
    mocks.getOrganization.mockRejectedValue(new Error("db down"));
    await sender.send();

    expect(sender.render).toHaveBeenCalledWith(expect.objectContaining({ organizationName: "" }));
    expect(mocks.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ subject: sender.subjectKey }));
  });
});
