import { beforeEach, describe, expect, test, vi } from "vitest";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/elements";
import type { TSurvey } from "@formbricks/types/surveys/types";
import {
  type EmailSendToOption,
  buildEmailSendToOptions,
  findEmailSendToOption,
} from "./email-send-to-options";

const { mockGetElementsFromBlocks, mockRecallToHeadline, mockGetTextContent } = vi.hoisted(() => ({
  mockGetElementsFromBlocks: vi.fn(),
  mockRecallToHeadline: vi.fn(),
  mockGetTextContent: vi.fn(),
}));

vi.mock("@/modules/survey/lib/client-utils", () => ({
  getElementsFromBlocks: mockGetElementsFromBlocks,
}));

vi.mock("@/lib/utils/recall", () => ({
  recallToHeadline: mockRecallToHeadline,
}));

vi.mock("@formbricks/types/surveys/validation", () => ({
  getTextContent: mockGetTextContent,
}));

const t = ((key: string) => key) as unknown as Parameters<typeof buildEmailSendToOptions>[0]["t"];

const makeSurvey = (overrides: Partial<TSurvey> = {}): TSurvey =>
  ({
    id: "survey1",
    blocks: [],
    hiddenFields: { enabled: true, fieldIds: [] },
    isVerifyEmailEnabled: false,
    ...overrides,
  }) as unknown as TSurvey;

describe("buildEmailSendToOptions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetElementsFromBlocks.mockReturnValue([]);
    // recallToHeadline returns a language-keyed map; the helper reads [selectedLanguageCode].
    mockRecallToHeadline.mockImplementation((headline: unknown) => headline);
    mockGetTextContent.mockImplementation((value: string) => value);
  });

  test("offers each email field of a form by its path", () => {
    mockGetElementsFromBlocks.mockReturnValue([
      {
        id: "form",
        type: TSurveyElementTypeEnum.FormFields,
        headline: { default: "Your account" },
        fields: [
          { id: "name", inputType: "text", label: { default: "Name" } },
          { id: "work", inputType: "email", label: { default: "Work email" } },
        ],
      },
    ]);

    const options = buildEmailSendToOptions({
      survey: makeSurvey(),
      teamMemberDetails: [],
      userEmail: "me@example.com",
      selectedLanguageCode: "default",
      t,
    });

    expect(options.filter(({ type }) => type !== "user")).toEqual([
      { id: "form.work", label: "Work email (Your account)", type: "formFieldElement" },
    ]);
  });

  test("includes OpenText(email) and ContactInfo(email.show) elements, skipping others", () => {
    mockGetElementsFromBlocks.mockReturnValue([
      { id: "q1", type: TSurveyElementTypeEnum.OpenText, inputType: "email", headline: { default: "Email" } },
      { id: "q2", type: TSurveyElementTypeEnum.OpenText, inputType: "text", headline: { default: "Name" } },
      {
        id: "q3",
        type: TSurveyElementTypeEnum.ContactInfo,
        email: { show: true },
        headline: { default: "Contact" },
      },
      {
        id: "q4",
        type: TSurveyElementTypeEnum.ContactInfo,
        email: { show: false },
        headline: { default: "Contact hidden" },
      },
    ]);

    const options = buildEmailSendToOptions({
      survey: makeSurvey(),
      teamMemberDetails: [],
      userEmail: "me@example.com",
      selectedLanguageCode: "default",
      t,
    });

    const elementOptions = options.filter(
      (o) => o.type === "openTextElement" || o.type === "contactInfoElement"
    );
    expect(elementOptions).toEqual([
      { id: "q1", type: "openTextElement", label: "Email" },
      { id: "q3", type: "contactInfoElement", label: "Contact" },
    ]);
  });

  test("maps hidden fields to options labelled by id", () => {
    // ENG-2628: the recipient list is enumerated from the survey's Embedded Data rows, which is what
    // the editor's Embedded Data card writes — the legacy column no longer decides this.
    const ingested = (storageKey: string) => ({
      field: {
        name: storageKey,
        source: "ingested" as const,
        dataType: "string" as const,
        defaultValue: null,
        locked: false,
        key: null,
      },
      link: { storageKey },
    });

    const options = buildEmailSendToOptions({
      survey: makeSurvey({ embeddedFields: [ingested("utm"), ingested("ref")] }),
      teamMemberDetails: [],
      userEmail: "me@example.com",
      selectedLanguageCode: "default",
      t,
    });

    expect(options.filter((o) => o.type === "hiddenField")).toEqual([
      { id: "utm", type: "hiddenField", label: "utm" },
      { id: "ref", type: "hiddenField", label: "ref" },
    ]);
  });

  test("labels an Embedded Data recipient by its name, and a shared one carries its library key", () => {
    // ENG-1853: the row reads as the field's name, not the storage key it is addressed by. The id is
    // untouched, so a recipient stored before this still resolves — see `findEmailSendToOption`.
    const options = buildEmailSendToOptions({
      survey: makeSurvey({
        embeddedFields: [
          {
            field: {
              name: "Billing contact",
              source: "ingested" as const,
              dataType: "string" as const,
              defaultValue: null,
              locked: false,
              key: "billing_contact",
            },
            link: { storageKey: "billing" },
          },
          {
            field: {
              name: "Referrer email",
              source: "ingested" as const,
              dataType: "string" as const,
              defaultValue: null,
              locked: false,
              key: null,
            },
            link: { storageKey: "ref" },
          },
        ],
      }),
      teamMemberDetails: [],
      userEmail: "me@example.com",
      selectedLanguageCode: "default",
      t,
    });

    expect(options.filter((o) => o.type === "hiddenField")).toEqual([
      {
        id: "billing",
        type: "hiddenField",
        label: "Billing contact",
        secondaryLabel: "billing_contact",
      },
      { id: "ref", type: "hiddenField", label: "Referrer email", secondaryLabel: undefined },
    ]);
  });

  test("a blank name falls back to the storage key rather than drawing an unreadable row", () => {
    // The same rule as the operand picker's, written out a second time here — so it needs its own
    // case, or one copy can be deleted with the suite still green.
    const options = buildEmailSendToOptions({
      survey: makeSurvey({
        embeddedFields: [
          {
            field: {
              name: "  ",
              source: "ingested" as const,
              dataType: "string" as const,
              defaultValue: null,
              locked: false,
              key: null,
            },
            link: { storageKey: "billing" },
          },
        ],
      }),
      teamMemberDetails: [],
      userEmail: "me@example.com",
      selectedLanguageCode: "default",
      t,
    });

    expect(options.filter((o) => o.type === "hiddenField")).toEqual([
      { id: "billing", type: "hiddenField", label: "billing", secondaryLabel: undefined },
    ]);
  });

  test("adds a verified-email option only when the survey enables it", () => {
    const withVerify = buildEmailSendToOptions({
      survey: makeSurvey({ isVerifyEmailEnabled: true }),
      teamMemberDetails: [],
      userEmail: "me@example.com",
      selectedLanguageCode: "default",
      t,
    });
    expect(withVerify.some((o) => o.type === "verifiedEmail" && o.id === "verifiedEmail")).toBe(true);

    const withoutVerify = buildEmailSendToOptions({
      survey: makeSurvey({ isVerifyEmailEnabled: false }),
      teamMemberDetails: [],
      userEmail: "me@example.com",
      selectedLanguageCode: "default",
      t,
    });
    expect(withoutVerify.some((o) => o.type === "verifiedEmail")).toBe(false);
  });

  test("surfaces team members and renames the current user to 'Yourself'", () => {
    const options = buildEmailSendToOptions({
      survey: makeSurvey(),
      teamMemberDetails: [
        { name: "Alice", email: "alice@example.com" },
        { name: "Me", email: "me@example.com" },
      ],
      userEmail: "me@example.com",
      selectedLanguageCode: "default",
      t,
    });

    const userOptions = options.filter((o) => o.type === "user");
    expect(userOptions).toEqual([
      { id: "alice@example.com", type: "user", label: "Alice (alice@example.com)" },
      { id: "me@example.com", type: "user", label: "Yourself (me@example.com)" },
    ]);
  });

  test("appends the current user as 'Yourself' when absent from the team roster", () => {
    const options = buildEmailSendToOptions({
      survey: makeSurvey(),
      teamMemberDetails: [{ name: "Alice", email: "alice@example.com" }],
      userEmail: "me@example.com",
      selectedLanguageCode: "default",
      t,
    });

    expect(options.filter((o) => o.type === "user")).toEqual([
      { id: "alice@example.com", type: "user", label: "Alice (alice@example.com)" },
      { id: "me@example.com", type: "user", label: "Yourself (me@example.com)" },
    ]);
  });

  test("without a survey (a Webhook workflow's email) offers only the team", () => {
    const options = buildEmailSendToOptions({
      survey: null,
      teamMemberDetails: [{ name: "Alice", email: "alice@example.com" }],
      userEmail: "me@example.com",
      selectedLanguageCode: "default",
      t,
    });

    expect(options).toEqual([
      { id: "alice@example.com", type: "user", label: "Alice (alice@example.com)" },
      { id: "me@example.com", type: "user", label: "Yourself (me@example.com)" },
    ]);
  });
});

describe("findEmailSendToOption", () => {
  const options: EmailSendToOption[] = [
    { id: "verifiedEmail", type: "verifiedEmail", label: "Verified email" },
    { id: "aBc123", type: "openTextElement", label: "Your email" },
    { id: "userEmail", type: "hiddenField", label: "userEmail" },
    { id: "alice@example.com", type: "user", label: "Alice (alice@example.com)" },
  ];

  test("matches a member option regardless of case", () => {
    // The v3 API and MCP tools accept `to` verbatim, so a stored recipient can differ in case from
    // the member's address while the runtime allowlist (which normalizes both sides) still sends it.
    expect(findEmailSendToOption(options, "Alice@Example.com")?.id).toBe("alice@example.com");
  });

  test("leaves a padded address unmatched, matching how the runtime classifies it", () => {
    // `isLiteralEmailRecipient` (z.email()) rejects surrounding whitespace, so a padded `to` is never
    // a literal recipient: enable/test skip it entirely and every run then fails resolving it as an
    // element id. Trimming it into a member match here would hide a warning that is correct.
    expect(findEmailSendToOption(options, " alice@example.com")).toBeUndefined();
    expect(findEmailSendToOption(options, "alice@example.com ")).toBeUndefined();
  });

  test("prefers an exact non-user match over a case-insensitive member match", () => {
    // A hidden field can be named after a member's address. Options are built elements-then-members,
    // so the exact id wins and the response's own value keeps resolving.
    const collidingOptions: EmailSendToOption[] = [
      { id: "Alice@Example.com", type: "hiddenField", label: "Alice@Example.com" },
      { id: "alice@example.com", type: "user", label: "Alice (alice@example.com)" },
    ];

    expect(findEmailSendToOption(collidingOptions, "Alice@Example.com")?.type).toBe("hiddenField");
    expect(findEmailSendToOption(collidingOptions, "ALICE@EXAMPLE.COM")?.type).toBe("user");
  });

  test("matches element and hidden-field ids case-sensitively", () => {
    expect(findEmailSendToOption(options, "aBc123")?.type).toBe("openTextElement");
    expect(findEmailSendToOption(options, "abc123")).toBeUndefined();
    expect(findEmailSendToOption(options, "userEmail")?.type).toBe("hiddenField");
    expect(findEmailSendToOption(options, "useremail")).toBeUndefined();
    expect(findEmailSendToOption(options, "verifiedEmail")?.type).toBe("verifiedEmail");
  });

  test("returns undefined for an empty value or a recipient no option covers", () => {
    expect(findEmailSendToOption(options, "")).toBeUndefined();
    expect(findEmailSendToOption(options, "outsider@external.example")).toBeUndefined();
  });
});
