import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { ContactIdentityTooLongError, updateAttributes } from "@/modules/ee/contacts/lib/attributes";
import {
  ContactDirectoryMissingError,
  requireWorkspaceContactDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import { getPersonSegmentIds } from "./segments";
import { updateUser } from "./update-user";

// Mock the cache functions
vi.mock("@/lib/cache", () => ({
  cache: {
    withCache: vi.fn(async (fn: () => Promise<unknown>) => await fn()), // Just execute the function without caching for tests
  },
}));

vi.mock("@/modules/ee/contacts/lib/attributes", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/ee/contacts/lib/attributes")>();
  return {
    ...actual,
    updateAttributes: vi.fn(),
  };
});

vi.mock("@/modules/ee/contacts/lib/contact-directory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/ee/contacts/lib/contact-directory")>();
  return { ...actual, requireWorkspaceContactDirectory: vi.fn() };
});

vi.mock("@formbricks/database", () => ({
  prisma: {
    contact: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
    language: {
      findMany: vi.fn(),
    },
  },
}));

vi.mock("./segments", () => ({
  getPersonSegmentIds: vi.fn(),
}));

const mockWorkspaceId = "workspace-id-mock";
const mockDirectoryId = "directory-id-mock";
const mockUserId = "test-user-id";
const mockContactId = "test-contact-id";
const mockUpdatedAt = new Date("2026-01-01T00:00:00.000Z");

const mockContactData = {
  id: mockContactId,
  attributes: [
    {
      id: "attribute-user-id",
      updatedAt: mockUpdatedAt,
      attributeKeyId: "key-user-id",
      attributeKey: { key: "userId", dataType: "string" as const },
      value: mockUserId,
      valueNumber: null,
      valueDate: null,
    },
    {
      id: "attribute-email",
      updatedAt: mockUpdatedAt,
      attributeKeyId: "key-email",
      attributeKey: { key: "email", dataType: "string" as const },
      value: "test@example.com",
      valueNumber: null,
      valueDate: null,
    },
  ],
  responses: [],
  displays: [],
};

// The loaded attributes identify hands to updateAttributes, so it neither re-reads nor rewrites them.
const mockStoredAttributes = [
  {
    id: "attribute-user-id",
    updatedAt: mockUpdatedAt,
    attributeKeyId: "key-user-id",
    key: "userId",
    dataType: "string",
    value: mockUserId,
    valueNumber: null,
    valueDate: null,
  },
  {
    id: "attribute-email",
    updatedAt: mockUpdatedAt,
    attributeKeyId: "key-email",
    key: "email",
    dataType: "string",
    value: "test@example.com",
    valueNumber: null,
    valueDate: null,
  },
];

describe("updateUser", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(requireWorkspaceContactDirectory).mockResolvedValue({
      id: mockDirectoryId,
      matchingKey: "email",
    });
    // Mock successful attribute updates
    vi.mocked(updateAttributes).mockResolvedValue({ success: true, messages: [] });
    // Mock segments
    vi.mocked(getPersonSegmentIds).mockResolvedValue(["segment1"]);
    // Default: workspace has no configured languages, so a non-canonical value is treated as junk.
    vi.mocked(prisma.language.findMany).mockResolvedValue([]);
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  test("should create a new contact if not found", async () => {
    vi.mocked(prisma.contact.findFirst).mockResolvedValue(null);
    vi.mocked(prisma.contact.create, { partial: true, deep: true }).mockResolvedValue(mockContactData);

    const result = await updateUser(mockWorkspaceId, mockUserId, "desktop");

    expect(prisma.contact.create).toHaveBeenCalledWith({
      data: {
        directory: { connect: { id: mockDirectoryId } },
        workspace: { connect: { id: mockWorkspaceId } },
        attributes: {
          create: [
            {
              attributeKey: {
                connect: { directoryId_key: { directoryId: mockDirectoryId, key: "userId" } },
              },
              value: mockUserId,
            },
          ],
        },
      },
      select: {
        id: true,
        attributes: {
          select: {
            id: true,
            updatedAt: true,
            attributeKeyId: true,
            attributeKey: { select: { key: true, dataType: true } },
            value: true,
            valueNumber: true,
            valueDate: true,
          },
        },
        responses: {
          select: {
            surveyId: true,
            createdAt: true,
            finished: true,
            survey: { select: { workspaceId: true } },
          },
        },
        displays: {
          select: {
            surveyId: true,
            createdAt: true,
            survey: { select: { workspaceId: true } },
          },
          orderBy: { createdAt: "desc" },
        },
      },
    });
    expect(result.state.data).toEqual(
      expect.objectContaining({
        contactId: mockContactId,
        userId: mockUserId,
        segments: ["segment1"],
        displays: [],
        responses: [],
        lastDisplayAt: null,
      })
    );
    expect(result.messages).toBeUndefined();
  });

  // A shared directory has one contact per userId, whichever workspace created it, so the lookup is by
  // directory only and never by the contact's or the key's origin workspace.
  test("finds the contact by its userId in the workspace's directory", async () => {
    vi.mocked(prisma.contact.findFirst, { partial: true, deep: true }).mockResolvedValue(mockContactData);

    const result = await updateUser(mockWorkspaceId, mockUserId, "desktop");

    expect(prisma.contact.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          directoryId: mockDirectoryId,
          attributes: {
            some: { attributeKey: { key: "userId", directoryId: mockDirectoryId }, value: mockUserId },
          },
        },
      })
    );
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(result.state.data?.contactId).toBe(mockContactId);
  });

  // ENG-1744: a new identity over the cap is refused before the contact is created; an existing
  // contact's own identity, stored before the cap, is still found and kept.
  describe("identity length", () => {
    test.each([
      ["userId", "u".repeat(501), undefined, 500],
      ["email", mockUserId, { email: `${"e".repeat(500)}@example.com` }, 255],
    ])(
      "refuses a new contact with a %s over its limit before creating it",
      async (key, userId, attrs, limit) => {
        vi.mocked(prisma.contact.findFirst).mockResolvedValue(null);

        const refusal = updateUser(mockWorkspaceId, userId, "desktop", attrs);

        await expect(refusal).rejects.toBeInstanceOf(ContactIdentityTooLongError);
        await expect(refusal).rejects.toThrow(`${key} must be at most ${String(limit)} characters`);
        expect(prisma.contact.create).not.toHaveBeenCalled();
        expect(updateAttributes).not.toHaveBeenCalled();
      }
    );

    test("creates a new contact with a 500-character userId", async () => {
      vi.mocked(prisma.contact.findFirst).mockResolvedValue(null);
      vi.mocked(prisma.contact.create, { partial: true, deep: true }).mockResolvedValue(mockContactData);

      await updateUser(mockWorkspaceId, "u".repeat(500), "desktop");

      expect(prisma.contact.create).toHaveBeenCalledOnce();
    });

    test("identifies an existing contact whose stored userId is over 500 characters", async () => {
      const storedUserId = "u".repeat(600);
      const storedContact = {
        ...mockContactData,
        attributes: [{ ...mockContactData.attributes[0], value: storedUserId }],
      };
      vi.mocked(prisma.contact.findFirst, { partial: true, deep: true }).mockResolvedValue(storedContact);

      const result = await updateUser(mockWorkspaceId, storedUserId, "desktop");

      expect(prisma.contact.create).not.toHaveBeenCalled();
      expect(result.state.data?.contactId).toBe(mockContactId);
    });
  });

  test("refuses a workspace with no directory before reading or creating anything", async () => {
    vi.mocked(requireWorkspaceContactDirectory).mockRejectedValue(new ContactDirectoryMissingError());

    await expect(updateUser(mockWorkspaceId, mockUserId, "desktop", { plan: "pro" })).rejects.toThrow(
      ContactDirectoryMissingError
    );
    expect(requireWorkspaceContactDirectory).toHaveBeenCalledWith(mockWorkspaceId);
    expect(prisma.contact.findFirst).not.toHaveBeenCalled();
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(updateAttributes).not.toHaveBeenCalled();
  });

  test("should update existing contact attributes and canonicalize the language", async () => {
    vi.mocked(prisma.contact.findFirst, { partial: true, deep: true }).mockResolvedValue(mockContactData);
    const newAttributes = { email: "new@example.com", language: "en" };

    const result = await updateUser(mockWorkspaceId, mockUserId, "desktop", newAttributes);

    // `en` is stored as its canonical BCP-47 tag `en-US`, but echoed back to the SDK in its bare legacy
    // form `en` (transitional SDK back-compat — see toLegacyLanguageCodes).
    expect(updateAttributes).toHaveBeenCalledWith(
      mockContactId,
      mockUserId,
      mockWorkspaceId,
      {
        email: "new@example.com",
        language: "en-US",
      },
      false,
      mockStoredAttributes
    );
    expect(result.state.data?.language).toBe("en");
    expect(result.messages).toBeUndefined();
  });

  test("should leave an already-canonical language untouched", async () => {
    vi.mocked(prisma.contact.findFirst, { partial: true, deep: true }).mockResolvedValue(mockContactData);
    const newAttributes = { email: "new@example.com", language: "de-DE" };

    const result = await updateUser(mockWorkspaceId, mockUserId, "desktop", newAttributes);

    expect(updateAttributes).toHaveBeenCalledWith(
      mockContactId,
      mockUserId,
      mockWorkspaceId,
      {
        email: "new@example.com",
        language: "de-DE",
      },
      false,
      mockStoredAttributes
    );
    // stored canonical `de-DE`, echoed back to the SDK as bare legacy `de`
    expect(result.state.data?.language).toBe("de");
  });

  test("should drop an invalid (unresolvable) language but keep other attributes", async () => {
    vi.mocked(prisma.contact.findFirst, { partial: true, deep: true }).mockResolvedValue(mockContactData);
    const newAttributes = { email: "new@example.com", language: "123" };

    const result = await updateUser(mockWorkspaceId, mockUserId, "desktop", newAttributes);

    // invalid language is removed from the write payload; the rest of the attributes still persist
    expect(updateAttributes).toHaveBeenCalledWith(
      mockContactId,
      mockUserId,
      mockWorkspaceId,
      {
        email: "new@example.com",
      },
      false,
      mockStoredAttributes
    );
    expect(result.state.data?.language).toBeUndefined();
    // ...and the caller is told the language was ignored
    expect(result.messages).toContain(
      "Ignored invalid language code '123'. The existing value was preserved."
    );
  });

  test("keeps a non-canonical value that is a configured survey-language alias (setLanguage(alias))", async () => {
    vi.mocked(prisma.contact.findFirst, { partial: true, deep: true }).mockResolvedValue(mockContactData);
    // Workspace has a German language whose custom alias is the human word "deutsch".
    vi.mocked(prisma.language.findMany, { partial: true, deep: true }).mockResolvedValue([
      { code: "de-DE", alias: "deutsch" },
    ]);
    const newAttributes = { email: "new@example.com", language: "deutsch" };

    const result = await updateUser(mockWorkspaceId, mockUserId, "desktop", newAttributes);

    // The alias doesn't canonicalize, but it matches a configured language -> stored verbatim, not dropped.
    expect(updateAttributes).toHaveBeenCalledWith(
      mockContactId,
      mockUserId,
      mockWorkspaceId,
      {
        email: "new@example.com",
        language: "deutsch",
      },
      false,
      mockStoredAttributes
    );
    // ...and it is echoed back verbatim so the SDK still matches the survey's "deutsch" alias.
    expect(result.state.data?.language).toBe("deutsch");
    expect(result.messages).toBeUndefined();
  });

  test("matches a configured alias case-insensitively and stores the configured casing", async () => {
    vi.mocked(prisma.contact.findFirst, { partial: true, deep: true }).mockResolvedValue(mockContactData);
    // Configured alias is lowercase "deutsch"; the SDK sends "DEUTSCH". Matching is case-insensitive
    // everywhere, so it's kept — and normalized to the CONFIGURED casing ("deutsch"), not the caller's
    // ("DEUTSCH"), so the persisted/echoed value stays consistent with the workspace config (mirrors how
    // codes are canonicalized).
    vi.mocked(prisma.language.findMany, { partial: true, deep: true }).mockResolvedValue([
      { code: "de-DE", alias: "deutsch" },
    ]);
    const newAttributes = { email: "new@example.com", language: "DEUTSCH" };

    const result = await updateUser(mockWorkspaceId, mockUserId, "desktop", newAttributes);

    expect(updateAttributes).toHaveBeenCalledWith(
      mockContactId,
      mockUserId,
      mockWorkspaceId,
      {
        email: "new@example.com",
        language: "deutsch",
      },
      false,
      mockStoredAttributes
    );
    expect(result.state.data?.language).toBe("deutsch");
    expect(result.messages).toBeUndefined();
  });

  test("surfaces a falsy-but-real invalid language (e.g. 0) instead of silently dropping it", async () => {
    vi.mocked(prisma.contact.findFirst, { partial: true, deep: true }).mockResolvedValue(mockContactData);
    const newAttributes = { email: "new@example.com", language: 0 };

    const result = await updateUser(mockWorkspaceId, mockUserId, "desktop", newAttributes);

    expect(updateAttributes).toHaveBeenCalledWith(
      mockContactId,
      mockUserId,
      mockWorkspaceId,
      {
        email: "new@example.com",
      },
      false,
      mockStoredAttributes
    );
    expect(result.state.data?.language).toBeUndefined();
    expect(result.messages).toContain("Ignored invalid language code '0'. The existing value was preserved.");
  });

  test("silently drops a blank / whitespace-only language (no message)", async () => {
    vi.mocked(prisma.contact.findFirst, { partial: true, deep: true }).mockResolvedValue(mockContactData);
    const newAttributes = { email: "new@example.com", language: "   " };

    const result = await updateUser(mockWorkspaceId, mockUserId, "desktop", newAttributes);

    expect(updateAttributes).toHaveBeenCalledWith(
      mockContactId,
      mockUserId,
      mockWorkspaceId,
      {
        email: "new@example.com",
      },
      false,
      mockStoredAttributes
    );
    expect(result.state.data?.language).toBeUndefined();
    expect(result.messages).toBeUndefined();
  });

  test("should not update attributes if they are the same", async () => {
    vi.mocked(prisma.contact.findFirst, { partial: true, deep: true }).mockResolvedValue(mockContactData);
    const existingAttributes = { email: "test@example.com" }; // Same as in mockContactData

    await updateUser(mockWorkspaceId, mockUserId, "desktop", existingAttributes);

    expect(updateAttributes).not.toHaveBeenCalled();
  });

  test("should return messages from updateAttributes if any", async () => {
    vi.mocked(prisma.contact.findFirst, { partial: true, deep: true }).mockResolvedValue(mockContactData);
    const newAttributes = { company: "Formbricks" };
    const updateMessages = [
      { code: "new_attribute_created", params: { key: "company", dataType: "string" } },
    ];
    vi.mocked(updateAttributes).mockResolvedValue({ success: true, messages: updateMessages });

    const result = await updateUser(mockWorkspaceId, mockUserId, "desktop", newAttributes);

    expect(updateAttributes).toHaveBeenCalledWith(
      mockContactId,
      mockUserId,
      mockWorkspaceId,
      newAttributes,
      false,
      mockStoredAttributes
    );
    expect(result.messages).toEqual(["Created new attribute 'company' with type 'string'"]);
  });

  test("should use device type 'phone'", async () => {
    vi.mocked(prisma.contact.findFirst, { partial: true, deep: true }).mockResolvedValue(mockContactData);
    await updateUser(mockWorkspaceId, mockUserId, "phone");
    expect(getPersonSegmentIds).toHaveBeenCalledWith(
      mockWorkspaceId,
      mockDirectoryId,
      mockContactId,
      mockUserId,
      "phone",
      {
        displays: [],
        responses: [],
      }
    );
  });

  test("should use device type 'desktop'", async () => {
    vi.mocked(prisma.contact.findFirst, { partial: true, deep: true }).mockResolvedValue(mockContactData);
    await updateUser(mockWorkspaceId, mockUserId, "desktop");
    expect(getPersonSegmentIds).toHaveBeenCalledWith(
      mockWorkspaceId,
      mockDirectoryId,
      mockContactId,
      mockUserId,
      "desktop",
      {
        displays: [],
        responses: [],
      }
    );
  });

  // ENG-3725: a failed segment check must fail the request, not report "no segments".
  test("fails when the segment membership check fails", async () => {
    vi.mocked(prisma.contact.findFirst, { partial: true, deep: true }).mockResolvedValue(mockContactData);
    vi.mocked(getPersonSegmentIds).mockRejectedValue(new Error("timeout exceeded when trying to connect"));

    await expect(updateUser(mockWorkspaceId, mockUserId, "desktop")).rejects.toThrow(
      "timeout exceeded when trying to connect"
    );
  });
});
