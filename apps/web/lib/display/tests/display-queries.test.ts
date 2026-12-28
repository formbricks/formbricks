import { mockDisplayId, mockSurveyId } from "./__mocks__/data.mock";
import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { Prisma } from "@formbricks/database/prisma";
import { PrismaErrorType } from "@formbricks/database/types/error";
import { DatabaseError, ValidationError } from "@formbricks/types/errors";
import {
  getDisplayCountByContactId,
  getDisplayCountBySurveyId,
  getDisplaysByContactId,
  getDisplaysBySurveyIdWithContact,
} from "../service";

const mockContactId = "clqnj99r9000008lebgf8734j";
const mockWorkspaceId = "clqkr8dlv000308jybb08evgz";
const firstPage = { take: 26, order: "desc" as const, after: null };
const mockResponseId = "clqnfg59i000208i426pb4wcv";
const mockDirectoryId = "clqdirectory0000000000001";

const mockDisplaysForContact = [
  {
    id: mockDisplayId,
    createdAt: new Date("2024-01-15T10:00:00Z"),
    surveyId: mockSurveyId,
  },
  {
    id: "clqkr5smu000208jy50v6g5k5",
    createdAt: new Date("2024-01-14T10:00:00Z"),
    surveyId: "clqkr8dlv000308jybb08evgs",
  },
];

const mockDisplaysWithContact = [
  {
    id: mockDisplayId,
    createdAt: new Date("2024-01-15T10:00:00Z"),
    surveyId: mockSurveyId,
    contact: {
      id: mockContactId,
      directoryId: mockDirectoryId,
      attributes: [
        { attributeKey: { key: "email" }, value: "test@example.com" },
        { attributeKey: { key: "userId" }, value: "user-123" },
      ],
    },
  },
  {
    id: "clqkr5smu000208jy50v6g5k5",
    createdAt: new Date("2024-01-14T10:00:00Z"),
    surveyId: "clqkr8dlv000308jybb08evgs",
    contact: {
      id: "clqnj99r9000008lebgf8734k",
      directoryId: mockDirectoryId,
      attributes: [{ attributeKey: { key: "userId" }, value: "user-456" }],
    },
  },
];

describe("getDisplayCountBySurveyId", () => {
  describe("Happy Path", () => {
    const dateRange = {
      min: new Date("2024-01-01T00:00:00.000Z"),
      max: new Date("2024-01-31T23:59:59.999Z"),
    };

    test("counts displays by surveyId", async () => {
      vi.mocked(prisma.display.count).mockResolvedValue(5);

      const result = await getDisplayCountBySurveyId(mockSurveyId);

      expect(result).toBe(5);
      expect(prisma.display.count).toHaveBeenCalledWith({
        where: {
          surveyId: mockSurveyId,
        },
      });
    });

    test("counts displays by date range when no response IDs are supplied", async () => {
      vi.mocked(prisma.display.count).mockResolvedValue(2);

      const result = await getDisplayCountBySurveyId(mockSurveyId, {
        createdAt: dateRange,
      });

      expect(result).toBe(2);
      expect(prisma.display.count).toHaveBeenCalledWith({
        where: {
          surveyId: mockSurveyId,
          createdAt: {
            gte: dateRange.min,
            lte: dateRange.max,
          },
        },
      });
    });

    test.each([
      { label: "no date bounds", createdAt: undefined },
      { label: "both date bounds", createdAt: dateRange },
    ])("binds response IDs as a single array with $label", async ({ createdAt }) => {
      const responseIds = [mockResponseId, "clqnfg59i000208i426pb4wcw"];
      vi.mocked(prisma.$queryRaw).mockResolvedValue([{ count: 2n }]);

      await expect(getDisplayCountBySurveyId(mockSurveyId, { createdAt, responseIds })).resolves.toBe(2);

      expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
      const [strings, ...values] = vi.mocked(prisma.$queryRaw).mock.calls[0] as [
        TemplateStringsArray,
        ...unknown[],
      ];
      expect(Prisma.sql(strings, ...values).values).toEqual([
        mockSurveyId,
        responseIds,
        ...(createdAt ? [createdAt.min, createdAt.max] : []),
      ]);
    });

    test("returns 0 without querying when responseIds filter is empty", async () => {
      const result = await getDisplayCountBySurveyId(mockSurveyId, { responseIds: [] });

      expect(result).toBe(0);
      expect(prisma.display.count).not.toHaveBeenCalled();
      expect(prisma.$queryRaw).not.toHaveBeenCalled();
    });
  });

  describe("Sad Path", () => {
    test("throws DatabaseError on PrismaClientKnownRequestError", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });

      vi.mocked(prisma.display.count).mockRejectedValue(errToThrow);

      await expect(getDisplayCountBySurveyId(mockSurveyId)).rejects.toThrow(DatabaseError);
    });
  });
});

describe("getDisplaysByContactId", () => {
  describe("Happy Path", () => {
    test("returns displays for a contact ordered by createdAt desc", async () => {
      vi.mocked(prisma.display.findMany, { partial: true, deep: true }).mockResolvedValue(
        mockDisplaysForContact
      );

      const result = await getDisplaysByContactId(mockContactId, mockWorkspaceId, {}, firstPage);

      expect(result).toEqual(mockDisplaysForContact);
      expect(prisma.display.findMany).toHaveBeenCalledWith({
        where: {
          contactId: mockContactId,
          contact: { directory: { workspaces: { some: { id: mockWorkspaceId } } } },
          survey: { workspaceId: mockWorkspaceId },
        },
        select: {
          id: true,
          createdAt: true,
          surveyId: true,
        },
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        take: 26,
      });
    });

    // ENG-7962: the contact page reads one page of displays, never all of them.
    test("reads one page after the cursor, inside the contact's workspace scope", async () => {
      vi.mocked(prisma.display.findMany).mockResolvedValue([]);
      const visibleSurveyWhere = { createdBy: "user-1" };
      const after = { createdAt: new Date("2026-12-01T10:00:00.000Z"), id: mockDisplayId };

      await getDisplaysByContactId(mockContactId, mockWorkspaceId, visibleSurveyWhere, {
        take: 26,
        order: "asc",
        after,
      });

      expect(prisma.display.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            AND: [
              {
                contactId: mockContactId,
                contact: { directory: { workspaces: { some: { id: mockWorkspaceId } } } },
                survey: { AND: [{ workspaceId: mockWorkspaceId }, visibleSurveyWhere] },
              },
              {
                createdAt: { gte: after.createdAt },
                OR: [{ createdAt: { gt: after.createdAt } }, { id: { gt: after.id } }],
              },
            ],
          },
          orderBy: [{ createdAt: "asc" }, { id: "asc" }],
          take: 26,
        })
      );
    });

    test("returns empty array when contact has no displays", async () => {
      vi.mocked(prisma.display.findMany).mockResolvedValue([]);

      const result = await getDisplaysByContactId(mockContactId, mockWorkspaceId, {}, firstPage);

      expect(result).toEqual([]);
    });

    // ENG-2290: a contact id alone is not a tenant boundary. The query must join through the
    // contact's workspace so an authorized workspace id cannot be paired with a foreign contact.
    // A shared directory shares its contacts, not their displays: only displays of this workspace's
    // surveys are listed, ANDed with the viewer's survey visibility.
    test("scopes the query to the workspace's directory and to the workspace's surveys", async () => {
      vi.mocked(prisma.display.findMany).mockResolvedValue([]);
      const visibleSurveyWhere = { createdBy: "user-1" };

      await getDisplaysByContactId(mockContactId, mockWorkspaceId, visibleSurveyWhere, firstPage);

      expect(prisma.display.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            contactId: mockContactId,
            contact: { directory: { workspaces: { some: { id: mockWorkspaceId } } } },
            survey: { AND: [{ workspaceId: mockWorkspaceId }, visibleSurveyWhere] },
          },
        })
      );
    });
  });

  describe("Sad Path", () => {
    test("throws a ValidationError if the contactId is invalid", async () => {
      await expect(getDisplaysByContactId("not-a-cuid", mockWorkspaceId, {}, firstPage)).rejects.toThrow(
        ValidationError
      );
    });

    test("throws DatabaseError on PrismaClientKnownRequestError", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });

      vi.mocked(prisma.display.findMany).mockRejectedValue(errToThrow);

      await expect(getDisplaysByContactId(mockContactId, mockWorkspaceId, {}, firstPage)).rejects.toThrow(
        DatabaseError
      );
    });

    test("throws generic Error for other exceptions", async () => {
      vi.mocked(prisma.display.findMany).mockRejectedValue(new Error("Mock error"));

      await expect(getDisplaysByContactId(mockContactId, mockWorkspaceId, {}, firstPage)).rejects.toThrow(
        Error
      );
    });
  });
});

// ENG-7963: the contact page's attributes section counts the contact's displays instead of loading
// them, through the same filter as the list, so the two numbers can't drift.
describe("getDisplayCountByContactId", () => {
  test("counts with the list's workspace, directory and survey-visibility filter", async () => {
    vi.mocked(prisma.display.count).mockResolvedValue(2);
    vi.mocked(prisma.display.findMany).mockResolvedValue([]);
    const visibleSurveyWhere = { createdBy: "user-1" };

    await expect(
      getDisplayCountByContactId(mockContactId, mockWorkspaceId, visibleSurveyWhere)
    ).resolves.toBe(2);
    await getDisplaysByContactId(mockContactId, mockWorkspaceId, visibleSurveyWhere, firstPage);

    // A display on a survey the viewer can't see fails `visibleSurveyWhere`, so it is not counted.
    const expectedWhere = {
      contactId: mockContactId,
      contact: { directory: { workspaces: { some: { id: mockWorkspaceId } } } },
      survey: { AND: [{ workspaceId: mockWorkspaceId }, visibleSurveyWhere] },
    };
    expect(prisma.display.count).toHaveBeenCalledWith({ where: expectedWhere });
    expect(prisma.display.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expectedWhere }));
  });

  test("throws a ValidationError if the contactId is invalid", async () => {
    await expect(getDisplayCountByContactId("not-a-cuid", mockWorkspaceId, {})).rejects.toThrow(
      ValidationError
    );
  });

  test("throws DatabaseError on PrismaClientKnownRequestError", async () => {
    vi.mocked(prisma.display.count).mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("Mock error", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      })
    );

    await expect(getDisplayCountByContactId(mockContactId, mockWorkspaceId, {})).rejects.toThrow(
      DatabaseError
    );
  });
});

describe("getDisplaysBySurveyIdWithContact", () => {
  /** The survey's workspace, on `directoryId`. */
  const mockWorkspaceDirectory = (directoryId: string | null) =>
    vi.mocked(prisma.survey.findUnique).mockResolvedValue({
      workspace: { contactDirectoryId: directoryId },
    } as never);

  beforeEach(() => {
    mockWorkspaceDirectory(mockDirectoryId);
  });

  describe("Happy Path", () => {
    test("returns displays with contact attributes transformed", async () => {
      vi.mocked(prisma.display.findMany, { partial: true, deep: true }).mockResolvedValue(
        mockDisplaysWithContact
      );

      const result = await getDisplaysBySurveyIdWithContact(mockSurveyId, 15, 0);

      expect(result).toEqual([
        {
          id: mockDisplayId,
          createdAt: new Date("2024-01-15T10:00:00Z"),
          surveyId: mockSurveyId,
          contact: {
            id: mockContactId,
            attributes: { email: "test@example.com", userId: "user-123" },
          },
        },
        {
          id: "clqkr5smu000208jy50v6g5k5",
          createdAt: new Date("2024-01-14T10:00:00Z"),
          surveyId: "clqkr8dlv000308jybb08evgs",
          contact: {
            id: "clqnj99r9000008lebgf8734k",
            attributes: { userId: "user-456" },
          },
        },
      ]);
    });

    test("calls prisma with correct where clause and pagination", async () => {
      vi.mocked(prisma.display.findMany).mockResolvedValue([]);

      await getDisplaysBySurveyIdWithContact(mockSurveyId, 15, 0);

      expect(prisma.display.findMany).toHaveBeenCalledWith({
        where: {
          surveyId: mockSurveyId,
          contactId: { not: null },
        },
        select: {
          id: true,
          createdAt: true,
          surveyId: true,
          contact: {
            select: {
              id: true,
              directoryId: true,
              attributes: {
                where: {
                  attributeKey: {
                    key: { in: ["email", "userId"] },
                  },
                },
                select: {
                  attributeKey: { select: { key: true } },
                  value: true,
                },
              },
            },
          },
        },
        orderBy: { createdAt: "desc" },
        take: 15,
        skip: 0,
      });
    });

    test("returns empty array when no displays found", async () => {
      vi.mocked(prisma.display.findMany).mockResolvedValue([]);

      const result = await getDisplaysBySurveyIdWithContact(mockSurveyId);

      expect(result).toEqual([]);
    });

    test("handles display with null contact", async () => {
      vi.mocked(prisma.display.findMany).mockResolvedValue([
        {
          id: mockDisplayId,
          createdAt: new Date("2024-01-15T10:00:00Z"),
          surveyId: mockSurveyId,
          contact: null,
        },
      ] as unknown as Awaited<ReturnType<typeof prisma.display.findMany>>);

      const result = await getDisplaysBySurveyIdWithContact(mockSurveyId);

      expect(result).toEqual([
        {
          id: mockDisplayId,
          createdAt: new Date("2024-01-15T10:00:00Z"),
          surveyId: mockSurveyId,
          contact: null,
        },
      ]);
    });

    // Decision 8: the contact's current email and userId belong to a directory the workspace has left.
    test("marks a contact of another directory unavailable, without its current attributes", async () => {
      vi.mocked(prisma.display.findMany).mockResolvedValue([
        {
          ...mockDisplaysWithContact[0],
          contact: { ...mockDisplaysWithContact[0].contact, directoryId: "clqolddirectory0000000001" },
        },
      ] as never);

      const [result] = await getDisplaysBySurveyIdWithContact(mockSurveyId);

      expect(result.contact).toEqual({ id: mockContactId, attributes: {}, unavailable: true });
    });

    test("marks every contact unavailable when the workspace has no directory", async () => {
      mockWorkspaceDirectory(null);
      vi.mocked(prisma.display.findMany, { partial: true, deep: true }).mockResolvedValue(
        mockDisplaysWithContact
      );

      const result = await getDisplaysBySurveyIdWithContact(mockSurveyId);

      expect(result.map(({ contact }) => contact?.unavailable)).toEqual([true, true]);
      expect(result.map(({ contact }) => contact?.attributes)).toEqual([{}, {}]);
    });
  });

  describe("Sad Path", () => {
    test("throws a ValidationError if the surveyId is invalid", async () => {
      await expect(getDisplaysBySurveyIdWithContact("not-a-cuid")).rejects.toThrow(ValidationError);
    });

    test("throws DatabaseError on PrismaClientKnownRequestError", async () => {
      const errToThrow = new Prisma.PrismaClientKnownRequestError("Mock error", {
        code: PrismaErrorType.UniqueConstraintViolation,
        clientVersion: "0.0.1",
      });

      vi.mocked(prisma.display.findMany).mockRejectedValue(errToThrow);

      await expect(getDisplaysBySurveyIdWithContact(mockSurveyId)).rejects.toThrow(DatabaseError);
    });

    test("throws generic Error for other exceptions", async () => {
      vi.mocked(prisma.display.findMany).mockRejectedValue(new Error("Mock error"));

      await expect(getDisplaysBySurveyIdWithContact(mockSurveyId)).rejects.toThrow(Error);
    });
  });
});
