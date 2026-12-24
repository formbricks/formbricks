import { beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { TDisplayCreateInput } from "@formbricks/types/displays";
import {
  DatabaseError,
  InvalidInputError,
  ResourceNotFoundError,
  ValidationError,
} from "@formbricks/types/errors";
import { validateInputs } from "@/lib/utils/validate";
import {
  ContactDirectoryMissingError,
  requireWorkspaceContactDirectory,
} from "@/modules/ee/contacts/lib/contact-directory";
import { getCreativeAttribution } from "@/modules/ee/creatives/lib/attribution";
import { getContactByUserId } from "./contact";
import { createDisplay } from "./display";

// The distribution check reads the database; its behaviour is covered by the client write integration tests
// (`distribution.integration.test.ts`). Here every write goes through no distribution.
vi.mock("@/modules/distributions/lib/write-distribution", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/distributions/lib/write-distribution")>()),
  checkWriteDistribution: vi.fn(() => Promise.resolve({ refused: false, distribution: null })),
  checkStoredResponseDistribution: vi.fn(() => Promise.resolve({ refused: false, distribution: null })),
}));

vi.mock("@/lib/utils/validate", () => ({
  validateInputs: vi.fn((inputs: [unknown, unknown][]) =>
    inputs.map((input: [unknown, unknown]) => input[0])
  ), // Pass through validation for testing
}));

vi.mock("@formbricks/database", () => ({
  prisma: {
    contact: {
      create: vi.fn(),
    },
    display: {
      create: vi.fn(),
    },
    survey: {
      findUnique: vi.fn(),
    },
  },
}));

vi.mock("@/modules/ee/contacts/lib/contact-directory", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/ee/contacts/lib/contact-directory")>();
  return { ...actual, requireWorkspaceContactDirectory: vi.fn() };
});

vi.mock("./contact", () => ({
  getContactByUserId: vi.fn(),
}));

vi.mock("@/modules/ee/creatives/lib/attribution", () => ({
  getCreativeAttribution: vi.fn(),
}));

const workspaceId = "cqiu9au22kgzgqjossdlp5qh";
const directoryId = "d7l2kq0x3m4n5p6r7s8t9u0v";
const surveyId = "kf4w7x11wut39ttl4j5v9ccg";
const userId = "test-user-id";
const contactId = "f9bufd72cffj19a7qj67z5fm";
const displayId = "apbycx5war0mfsyztgpwb8wr";

const displayInput: TDisplayCreateInput = {
  workspaceId,
  surveyId,
  userId,
};

const displayInputWithoutUserId: TDisplayCreateInput = {
  workspaceId,
  surveyId,
};

const mockContact = {
  id: contactId,
  workspaceId,
  directoryId: null,
  userId,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const mockDisplay = {
  id: displayId,
  contactId,
  surveyId,
  responseId: null,
  creativeId: null,
  distributionId: null,
  source: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const mockDisplayWithoutContact = {
  id: displayId,
  contactId: null,
  surveyId,
  responseId: null,
  creativeId: null,
  distributionId: null,
  source: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const mockSurvey = {
  id: surveyId,
  name: "Test Survey",
  workspaceId,
  status: "inProgress",
} as Awaited<ReturnType<typeof prisma.survey.findUnique>>;

describe("createDisplay", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Passes each value through, as a successful validation returns it.
    vi.mocked(validateInputs).mockImplementation((...pairs) => pairs.map(([value]) => value));
    vi.mocked(prisma.survey.findUnique).mockResolvedValue(mockSurvey);
    vi.mocked(requireWorkspaceContactDirectory).mockResolvedValue({ id: directoryId, matchingKey: "email" });
  });

  test("should create a display with existing contact successfully", async () => {
    vi.mocked(getContactByUserId).mockResolvedValue(mockContact);
    vi.mocked(prisma.display.create).mockResolvedValue(mockDisplay);

    const result = await createDisplay(displayInput);

    expect(validateInputs).toHaveBeenCalledWith([displayInput, expect.any(Object)]);
    expect(getContactByUserId).toHaveBeenCalledWith(directoryId, userId);
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(prisma.display.create).toHaveBeenCalledWith({
      data: {
        survey: { connect: { id: surveyId } },
        contact: { connect: { id: contactId } },
      },
      select: { id: true, contactId: true, surveyId: true },
    });
    expect(result).toEqual(mockDisplay);
  });

  test("should create a display and new contact when contact does not exist", async () => {
    vi.mocked(getContactByUserId).mockResolvedValue(null);
    vi.mocked(prisma.contact.create).mockResolvedValue(mockContact);
    vi.mocked(prisma.display.create).mockResolvedValue(mockDisplay);

    const result = await createDisplay(displayInput);

    expect(validateInputs).toHaveBeenCalledWith([displayInput, expect.any(Object)]);
    expect(getContactByUserId).toHaveBeenCalledWith(directoryId, userId);
    expect(prisma.contact.create).toHaveBeenCalledWith({
      data: {
        directoryId,
        workspaceId,
        attributes: {
          create: {
            attributeKey: {
              connect: { directoryId_key: { directoryId, key: "userId" } },
            },
            value: userId,
          },
        },
      },
    });
    expect(prisma.display.create).toHaveBeenCalledWith({
      data: {
        survey: { connect: { id: surveyId } },
        contact: { connect: { id: contactId } },
      },
      select: { id: true, contactId: true, surveyId: true },
    });
    expect(result).toEqual(mockDisplay);
  });

  test("refuses a userId for a workspace with no directory before creating anything", async () => {
    vi.mocked(requireWorkspaceContactDirectory).mockRejectedValue(new ContactDirectoryMissingError());

    await expect(createDisplay(displayInput)).rejects.toThrow(ContactDirectoryMissingError);
    expect(getContactByUserId).not.toHaveBeenCalled();
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(prisma.display.create).not.toHaveBeenCalled();
  });

  test("should create a display without contact when userId is not provided", async () => {
    vi.mocked(prisma.display.create).mockResolvedValue(mockDisplayWithoutContact);

    const result = await createDisplay(displayInputWithoutUserId);

    expect(validateInputs).toHaveBeenCalledWith([displayInputWithoutUserId, expect.any(Object)]);
    expect(getContactByUserId).not.toHaveBeenCalled();
    expect(requireWorkspaceContactDirectory).not.toHaveBeenCalled();
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(prisma.display.create).toHaveBeenCalledWith({
      data: {
        survey: { connect: { id: surveyId } },
      },
      select: { id: true, contactId: true, surveyId: true },
    });
    expect(result).toEqual(mockDisplayWithoutContact);
  });

  describe("opened by a creative", () => {
    const creativeId = "clh7m1qkx0000qwer1234abcd";

    test("records the creative when it is in the workspace and opens this survey", async () => {
      vi.mocked(getCreativeAttribution).mockResolvedValue({ id: creativeId, name: "Feedback tab" });
      vi.mocked(prisma.display.create).mockResolvedValue(mockDisplayWithoutContact);

      await createDisplay({ ...displayInputWithoutUserId, creativeId });

      expect(getCreativeAttribution).toHaveBeenCalledWith({ creativeId, workspaceId, surveyId });
      expect(prisma.display.create).toHaveBeenCalledWith({
        data: { survey: { connect: { id: surveyId } }, creativeId },
        select: { id: true, contactId: true, surveyId: true },
      });
    });

    test("still creates the display, without the creative, when the creative does not check out", async () => {
      vi.mocked(getCreativeAttribution).mockResolvedValue(null);
      vi.mocked(prisma.display.create).mockResolvedValue(mockDisplayWithoutContact);

      const result = await createDisplay({ ...displayInputWithoutUserId, creativeId });

      expect(prisma.display.create).toHaveBeenCalledWith({
        data: { survey: { connect: { id: surveyId } } },
        select: { id: true, contactId: true, surveyId: true },
      });
      expect(result).toEqual(mockDisplayWithoutContact);
    });

    test("looks no creative up when none opened the survey", async () => {
      vi.mocked(prisma.display.create).mockResolvedValue(mockDisplayWithoutContact);

      await createDisplay(displayInputWithoutUserId);

      expect(getCreativeAttribution).not.toHaveBeenCalled();
    });
  });

  test("should throw ValidationError if validation fails", async () => {
    const validationError = new ValidationError("Validation failed");
    vi.mocked(validateInputs).mockImplementation(() => {
      throw validationError;
    });

    await expect(createDisplay(displayInput)).rejects.toThrow(ValidationError);
    expect(getContactByUserId).not.toHaveBeenCalled();
    expect(prisma.display.create).not.toHaveBeenCalled();
  });

  test("should throw ResourceNotFoundError and create no contact when the survey does not exist", async () => {
    // An unknown userId would create a contact if the survey were not checked first.
    vi.mocked(getContactByUserId).mockResolvedValue(null);
    vi.mocked(prisma.survey.findUnique).mockResolvedValue(null);

    await expect(createDisplay(displayInput)).rejects.toThrow(new ResourceNotFoundError("Survey", surveyId));
    expect(prisma.survey.findUnique).toHaveBeenCalledWith({
      where: { id: surveyId, workspaceId },
      select: { status: true, type: true },
    });
    expect(getContactByUserId).not.toHaveBeenCalled();
    expect(prisma.contact.create).not.toHaveBeenCalled();
    expect(prisma.display.create).not.toHaveBeenCalled();
  });

  test.each(["draft", "paused", "completed"])(
    "should throw InvalidInputError and create no contact when survey status is %s",
    async (status) => {
      vi.mocked(getContactByUserId).mockResolvedValue(null);
      vi.mocked(prisma.survey.findUnique).mockResolvedValue({ ...mockSurvey, status } as unknown as Awaited<
        ReturnType<typeof prisma.survey.findUnique>
      >);

      await expect(createDisplay(displayInput)).rejects.toThrow(InvalidInputError);
      expect(getContactByUserId).not.toHaveBeenCalled();
      expect(prisma.contact.create).not.toHaveBeenCalled();
      expect(prisma.display.create).not.toHaveBeenCalled();
    }
  );

  test("should throw DatabaseError on other Prisma known request errors", async () => {
    const prismaError = new Prisma.PrismaClientKnownRequestError("Database error", {
      code: "P2002",
      clientVersion: "2.0.0",
    });
    vi.mocked(getContactByUserId).mockResolvedValue(mockContact);
    vi.mocked(prisma.display.create).mockRejectedValue(prismaError);

    await expect(createDisplay(displayInput)).rejects.toThrow(DatabaseError);
    expect(getContactByUserId).toHaveBeenCalledWith(directoryId, userId);
    expect(prisma.display.create).toHaveBeenCalled();
  });

  test("should throw original error on other errors during display creation", async () => {
    const genericError = new Error("Something went wrong");
    vi.mocked(getContactByUserId).mockResolvedValue(mockContact);
    vi.mocked(prisma.display.create).mockRejectedValue(genericError);

    await expect(createDisplay(displayInput)).rejects.toThrow(genericError);
    expect(getContactByUserId).toHaveBeenCalledWith(directoryId, userId);
    expect(prisma.display.create).toHaveBeenCalled();
  });

  test("should throw error if getContactByUserId fails", async () => {
    const contactError = new Error("Failed to get contact");
    vi.mocked(getContactByUserId).mockRejectedValue(contactError);

    await expect(createDisplay(displayInput)).rejects.toThrow(contactError);
    expect(getContactByUserId).toHaveBeenCalledWith(directoryId, userId);
    expect(prisma.display.create).not.toHaveBeenCalled();
  });

  test("should throw error if contact creation fails", async () => {
    const contactCreateError = new Error("Failed to create contact");
    vi.mocked(getContactByUserId).mockResolvedValue(null);
    vi.mocked(prisma.contact.create).mockRejectedValue(contactCreateError);

    await expect(createDisplay(displayInput)).rejects.toThrow(contactCreateError);
    expect(getContactByUserId).toHaveBeenCalledWith(directoryId, userId);
    expect(prisma.contact.create).toHaveBeenCalled();
    expect(prisma.display.create).not.toHaveBeenCalled();
  });
});
