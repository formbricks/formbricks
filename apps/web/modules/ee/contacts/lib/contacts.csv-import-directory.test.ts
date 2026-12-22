import {
  memberActor,
  mockDirectory,
  mockSegmentId,
  mockSurveyId,
  mockWorkspaceId,
} from "./__mocks__/contacts-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { ValidationError } from "@formbricks/types/errors";
import { MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT } from "@/lib/constants";
import { getSurvey } from "@/lib/survey/service";
import { buildContactSurveyLink } from "@/modules/ee/contacts/lib/contact-survey-link";
import { segmentFilterToPrismaQuery } from "@/modules/ee/contacts/segments/lib/filter/prisma-query";
import { getSegment } from "@/modules/ee/contacts/segments/lib/segments";
import { generatePersonalLinks } from "./contacts";
import { createContactsFromCSV } from "./contacts-csv-upload";

describe("Contacts Lib", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("createContactsFromCSV in a contact directory", () => {
    const keys = [
      { key: "email", id: "key-email", dataType: "string" as const },
      { key: "userId", id: "key-user", dataType: "string" as const },
    ];
    type TCreatedContact = Awaited<ReturnType<typeof prisma.contact.create>>;
    const existing = (id: string, attributes: Record<string, string>) => ({
      id,
      attributes: Object.entries(attributes).map(([key, value]) => ({
        attributeKey: { key, id: `key-${key}` },
        value,
      })),
    });

    beforeEach(() => {
      vi.mocked(prisma.contactAttribute.findMany).mockResolvedValue([]);
      vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true }).mockResolvedValue(keys);
    });

    test("reads contacts, userIds and keys of the directory, oldest contact first", async () => {
      vi.mocked(prisma.contact.findMany).mockResolvedValueOnce([]);
      vi.mocked(prisma.contact.create).mockResolvedValue({
        id: "new-1",
        attributes: [],
      } as unknown as TCreatedContact);

      await createContactsFromCSV([{ email: "a@example.com" }], mockWorkspaceId, mockDirectory, "skip", {});

      expect(prisma.contact.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            directoryId: "directory-123",
            attributes: {
              some: {
                attributeKey: { key: "email", directoryId: "directory-123" },
                value: { in: ["a@example.com"] },
              },
            },
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
        })
      );
      expect(prisma.contactAttributeKey.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { directoryId: "directory-123" } })
      );
      expect(prisma.contact.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ directoryId: "directory-123", workspaceId: mockWorkspaceId }),
        })
      );
    });

    test("creates new keys in the directory, with the workspace as their origin", async () => {
      vi.mocked(prisma.contact.findMany).mockResolvedValueOnce([]);
      vi.mocked(prisma.contactAttributeKey.findMany, { partial: true, deep: true })
        .mockResolvedValueOnce(keys)
        .mockResolvedValueOnce([{ key: "plan", id: "key-plan", dataType: "string" as const }]);
      vi.mocked(prisma.contactAttributeKey.createMany).mockResolvedValue({ count: 1 });
      vi.mocked(prisma.contact.create).mockResolvedValue({
        id: "new-1",
        attributes: [],
      } as unknown as TCreatedContact);

      await createContactsFromCSV(
        [{ email: "a@example.com", plan: "pro" }],
        mockWorkspaceId,
        mockDirectory,
        "skip",
        {}
      );

      expect(prisma.contactAttributeKey.createMany).toHaveBeenCalledWith({
        data: [
          expect.objectContaining({
            key: "plan",
            directoryId: "directory-123",
            workspaceId: mockWorkspaceId,
          }),
        ],
        skipDuplicates: true,
      });
      expect(prisma.contactAttributeKey.findMany).toHaveBeenLastCalledWith(
        expect.objectContaining({ where: { directoryId: "directory-123", key: { in: ["plan"] } } })
      );
    });

    test("a row matching several contacts updates the one with the row's userId and counts it", async () => {
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        existing("oldest", { email: "a@example.com", userId: "u-old" }),
        existing("same-user", { email: "a@example.com", userId: "u-1" }),
      ]);
      vi.mocked(prisma.contact.update).mockResolvedValue({
        id: "same-user",
        attributes: [],
      } as unknown as Awaited<ReturnType<typeof prisma.contact.update>>);

      const result = await createContactsFromCSV(
        [{ email: "a@example.com", userId: "u-1" }],
        mockWorkspaceId,
        mockDirectory,
        "update",
        {}
      );

      expect(prisma.contact.update).toHaveBeenCalledTimes(1);
      expect(prisma.contact.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "same-user" } })
      );
      expect(result).toEqual(expect.objectContaining({ multiMatchCount: 1 }));
    });

    test("a row matching several contacts with no userId match updates the oldest", async () => {
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        existing("oldest", { email: "a@example.com" }),
        existing("newer", { email: "a@example.com" }),
        existing("single", { email: "b@example.com" }),
      ]);
      vi.mocked(prisma.contactAttribute.deleteMany).mockResolvedValue({ count: 1 });
      vi.mocked(prisma.contact.update).mockResolvedValue({
        id: "oldest",
        attributes: [],
      } as unknown as Awaited<ReturnType<typeof prisma.contact.update>>);

      const result = await createContactsFromCSV(
        [{ email: "a@example.com" }, { email: "b@example.com" }],
        mockWorkspaceId,
        mockDirectory,
        "overwrite",
        {}
      );

      const updatedIds = vi.mocked(prisma.contact.update).mock.calls.map(([args]) => args.where.id);
      expect(updatedIds.sort((a, b) => (a ?? "").localeCompare(b ?? ""))).toEqual(["oldest", "single"]);
      expect(prisma.contactAttribute.deleteMany).not.toHaveBeenCalledWith({ where: { contactId: "newer" } });
      expect(result).toEqual(expect.objectContaining({ multiMatchCount: 1 }));
    });

    test("skipped rows are not counted as multi-matches", async () => {
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        existing("oldest", { email: "a@example.com" }),
        existing("newer", { email: "a@example.com" }),
      ]);

      const result = await createContactsFromCSV(
        [{ email: "a@example.com" }],
        mockWorkspaceId,
        mockDirectory,
        "skip",
        {}
      );

      expect(prisma.contact.update).not.toHaveBeenCalled();
      expect(result).toEqual({ contacts: [], multiMatchCount: 0, leftOutCounts: { email: 0, userId: 0 } });
    });

    test("a userId directory matches rows on userId and checks only email against other contacts", async () => {
      const userIdDirectory = { id: "directory-user", matchingKey: "userId" as const };
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValueOnce([
        existing("user-contact", { userId: "user-1" }),
      ]);
      vi.mocked(prisma.contact.update).mockResolvedValue({
        id: "user-contact",
        attributes: [],
      } as unknown as Awaited<ReturnType<typeof prisma.contact.update>>);

      await createContactsFromCSV(
        [{ userId: "user-1", email: "new@example.com" }],
        mockWorkspaceId,
        userIdDirectory,
        "update",
        {}
      );

      expect(prisma.contact.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            attributes: {
              some: {
                attributeKey: { key: "userId", directoryId: "directory-user" },
                value: { in: ["user-1"] },
              },
            },
          }),
        })
      );
      // The userId picks the contact, so only the email can belong to another contact.
      expect(prisma.contactAttribute.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            OR: [
              {
                attributeKey: { key: "email", directoryId: "directory-user" },
                value: { in: ["new@example.com"] },
              },
            ],
          },
        })
      );
      expect(prisma.contact.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: "user-contact" } })
      );
    });

    test("a userId directory refuses rows without userId before any read or write", async () => {
      const userIdDirectory = { id: "directory-user", matchingKey: "userId" as const };

      await expect(
        createContactsFromCSV([{ email: "a@example.com" }], mockWorkspaceId, userIdDirectory, "skip", {})
      ).rejects.toThrow("Missing userId field for one or more records");
      expect(prisma.contact.findMany).not.toHaveBeenCalled();
      expect(prisma.contact.create).not.toHaveBeenCalled();
    });
  });

  describe("createContactsFromCSV: the directory's attribute key cap", () => {
    // The directory already holds `existing` keys, email first; the CSV adds `adding` new ones.
    const setup = (existing: number, adding: number) => {
      const existingKeys = [
        { key: "email", id: "key-email", dataType: "string" },
        ...Array.from({ length: existing - 1 }, (_, i) => ({
          key: `old_${i}`,
          id: `key-${i}`,
          dataType: "string",
        })),
      ];
      const newColumns = Object.fromEntries(Array.from({ length: adding }, (_, i) => [`new_${i}`, "x"]));
      vi.mocked(prisma.contact.findMany).mockResolvedValueOnce([]);
      vi.mocked(prisma.contactAttribute.findMany).mockResolvedValue([]);
      vi.mocked(prisma.contactAttributeKey.findMany)
        .mockResolvedValueOnce(existingKeys as never)
        .mockResolvedValueOnce(Object.keys(newColumns).map((key) => ({ key, id: `id-${key}` })) as never);
      vi.mocked(prisma.contactAttributeKey.createMany).mockResolvedValue({ count: adding });
      vi.mocked(prisma.contact.create).mockResolvedValue({ id: "new-contact" } as never);
      return [{ email: "ada@example.com", ...newColumns }];
    };

    test(`creates keys up to ${MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT} in the directory`, async () => {
      const csvData = setup(MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT - 5, 5);

      const result = await createContactsFromCSV(csvData, mockWorkspaceId, mockDirectory, "skip", {});

      expect("contacts" in result).toBe(true);
      expect(prisma.contactAttributeKey.createMany).toHaveBeenCalledTimes(1);
    });

    test("refuses an import that would pass the cap before creating any key, naming the cap", async () => {
      const csvData = setup(MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT - 5, 6);

      await expect(
        createContactsFromCSV(csvData, mockWorkspaceId, mockDirectory, "skip", {})
      ).rejects.toThrow(
        new ValidationError(
          `Importing these contacts adds 6 attribute keys, past the ${MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT} a contact directory can have`
        )
      );
      expect(prisma.contactAttributeKey.createMany).not.toHaveBeenCalled();
      expect(prisma.contact.create).not.toHaveBeenCalled();
    });

    test("counts nothing against the cap for columns that are existing keys", async () => {
      const csvData = setup(MAX_ATTRIBUTE_CLASSES_PER_ENVIRONMENT, 0);

      const result = await createContactsFromCSV(csvData, mockWorkspaceId, mockDirectory, "skip", {});

      expect("contacts" in result).toBe(true);
      expect(prisma.contactAttributeKey.createMany).not.toHaveBeenCalled();
    });
  });

  describe("generatePersonalLinks", () => {
    beforeEach(() => {
      // Default: survey lives in the same workspace as the segment so the
      // cross-tenant guard passes. Individual tests override as needed.
      vi.mocked(getSurvey).mockResolvedValue({ workspaceId: mockWorkspaceId } as Awaited<
        ReturnType<typeof getSurvey>
      >);
    });

    test("generates survey links for contacts in segment", async () => {
      const mockPrismaContactData = [
        {
          id: "contact-1",
          attributes: [
            { value: "john@example.com", attributeKey: { key: "email", name: "Email" } },
            { value: "John", attributeKey: { key: "name", name: "Name" } },
          ],
        },
        {
          id: "contact-2",
          attributes: [
            { value: "jane@example.com", attributeKey: { key: "email", name: "Email" } },
            { value: "Jane", attributeKey: { key: "name", name: "Name" } },
          ],
        },
      ];

      const mockSegmentData = {
        id: mockSegmentId,
        filters: [],
        workspaceId: mockWorkspaceId,
        directoryId: `dir-${mockWorkspaceId}`,
      };

      vi.mocked(getSegment, { partial: true, deep: true }).mockResolvedValue(mockSegmentData);
      vi.mocked(segmentFilterToPrismaQuery).mockResolvedValue({
        ok: true,
        data: { whereClause: { workspaceId: mockWorkspaceId } },
      } as unknown as Awaited<ReturnType<typeof segmentFilterToPrismaQuery>>);
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValue(
        mockPrismaContactData
      );

      vi.mocked(buildContactSurveyLink)
        .mockReturnValueOnce({ ok: true, data: "https://survey.com/c/token1" })
        .mockReturnValueOnce({ ok: true, data: "https://survey.com/c/token2" });

      const result = await generatePersonalLinks(mockSurveyId, mockSegmentId, memberActor);

      expect(result).toHaveLength(2);
      expect(result![0]!.contactId).toBe("contact-1");
      expect(result![0]!.surveyUrl).toBe("https://survey.com/c/token1");
    });

    test("loads the survey once and builds every link from it", async () => {
      vi.mocked(getSegment, { partial: true, deep: true }).mockResolvedValue({
        id: mockSegmentId,
        filters: [],
        workspaceId: mockWorkspaceId,
        directoryId: `dir-${mockWorkspaceId}`,
      });
      vi.mocked(segmentFilterToPrismaQuery).mockResolvedValue({
        ok: true,
        data: { whereClause: { workspaceId: mockWorkspaceId } },
      } as unknown as Awaited<ReturnType<typeof segmentFilterToPrismaQuery>>);
      const segmentContacts = [
        { id: "contact-1", attributes: [] },
        { id: "contact-2", attributes: [] },
        { id: "contact-3", attributes: [] },
      ];
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValue(segmentContacts);
      vi.mocked(buildContactSurveyLink).mockReturnValue({ ok: true, data: "https://survey.com/c/token" });

      const result = await generatePersonalLinks(mockSurveyId, mockSegmentId, memberActor);

      expect(result).toHaveLength(3);
      expect(getSurvey).toHaveBeenCalledTimes(1);
      const survey = await vi.mocked(getSurvey).mock.results[0].value;
      expect(buildContactSurveyLink).toHaveBeenCalledTimes(3);
      for (const call of vi.mocked(buildContactSurveyLink).mock.calls) {
        expect(call[1]).toBe(survey);
      }
    });

    test("generates survey links with expiration", async () => {
      const mockPrismaContactData = [
        {
          id: "contact-1",
          attributes: [{ value: "john@example.com", attributeKey: { key: "email", name: "Email" } }],
        },
      ];

      const mockSegmentData = {
        id: mockSegmentId,
        filters: [],
        workspaceId: mockWorkspaceId,
        directoryId: `dir-${mockWorkspaceId}`,
      };

      vi.mocked(getSegment, { partial: true, deep: true }).mockResolvedValue(mockSegmentData);
      vi.mocked(segmentFilterToPrismaQuery).mockResolvedValue({
        ok: true,
        data: { whereClause: { workspaceId: mockWorkspaceId } },
      } as unknown as Awaited<ReturnType<typeof segmentFilterToPrismaQuery>>);
      vi.mocked(prisma.contact.findMany, { partial: true, deep: true }).mockResolvedValue(
        mockPrismaContactData
      );
      vi.mocked(buildContactSurveyLink).mockReturnValue({
        ok: true,
        data: "https://survey.com/c/token1",
      });

      const result = await generatePersonalLinks(mockSurveyId, mockSegmentId, memberActor, 7);

      const links = result!;
      expect(links).toHaveLength(1);
      expect(links[0]!.expirationDays).toBe(7);
      expect(buildContactSurveyLink).toHaveBeenCalledWith(
        "contact-1",
        expect.objectContaining({ workspaceId: mockWorkspaceId }),
        7
      );
    });
  });
});
