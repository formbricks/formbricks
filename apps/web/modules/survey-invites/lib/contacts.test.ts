import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { getSurveyInviteContactLabels, resolveSurveyInviteContacts } from "./contacts";

/**
 * How a create call's rows name their contact (spec 5.2, "Contact"): by ID, email or user ID, and only
 * inside the workspace's contact directory.
 */

const { mockGetContactIdsByAttributeValues } = vi.hoisted(() => ({
  mockGetContactIdsByAttributeValues: vi.fn(),
}));

vi.mock("@/modules/ee/unify-feedback/lib/contacts", () => ({
  getContactIdsByAttributeValues: mockGetContactIdsByAttributeValues,
}));

const WORKSPACE = "workspace1";

// The directory's attribute values: email and user ID each name one contact.
const ATTRIBUTES: Record<"email" | "userId", Record<string, string>> = {
  email: { "ada@example.com": "contactAda" },
  userId: { "user-42": "contactBob" },
};

beforeEach(() => {
  mockGetContactIdsByAttributeValues.mockImplementation(
    (_workspaceId: string, key: "email" | "userId", values: string[]) =>
      Promise.resolve(
        Object.fromEntries(
          values.filter((value) => Object.hasOwn(ATTRIBUTES[key], value)).map((v) => [v, ATTRIBUTES[key][v]])
        )
      )
  );
});

describe("resolveSurveyInviteContacts", () => {
  test("an ID counts only when the workspace's directory holds that contact", async () => {
    prisma.contact.findMany.mockResolvedValue([{ id: "contactInDirectory" }] as never);

    const find = await resolveSurveyInviteContacts(WORKSPACE, [
      { id: "contactInDirectory" },
      { id: "contactElsewhere" },
    ]);

    expect(find({ id: "contactInDirectory" })).toBe("contactInDirectory");
    expect(find({ id: "contactElsewhere" })).toBeNull();
    const { where } = prisma.contact.findMany.mock.calls[0][0] as { where: unknown };
    expect(where).toMatchObject({ directory: { workspaces: { some: { id: WORKSPACE } } } });
  });

  test("an email or user ID finds the contact its directory attribute names", async () => {
    const find = await resolveSurveyInviteContacts(WORKSPACE, [
      { email: "ada@example.com" },
      { userId: "user-42" },
    ]);

    expect(find({ email: "ada@example.com" })).toBe("contactAda");
    expect(find({ userId: "user-42" })).toBe("contactBob");
    expect(mockGetContactIdsByAttributeValues).toHaveBeenCalledWith(WORKSPACE, "email", ["ada@example.com"]);
  });

  test("an email or user ID nobody holds finds nobody, also one named like an object property", async () => {
    const find = await resolveSurveyInviteContacts(WORKSPACE, [
      { email: "nobody@example.com" },
      { email: "toString" },
      { userId: "__proto__" },
    ]);

    expect(find({ email: "nobody@example.com" })).toBeNull();
    expect(find({ email: "toString" })).toBeNull();
    expect(find({ userId: "__proto__" })).toBeNull();
  });

  test("a call that names no contact by ID reads no contacts by ID", async () => {
    await resolveSurveyInviteContacts(WORKSPACE, [{ email: "ada@example.com" }]);

    expect(prisma.contact.findMany).not.toHaveBeenCalled();
  });
});

describe("getSurveyInviteContactLabels", () => {
  test("reads only contacts that have an invite on the survey, with their email and user ID", async () => {
    prisma.contact.findMany.mockResolvedValue([
      {
        id: "contactAda",
        attributes: [
          { value: "ada@example.com", attributeKey: { key: "email" } },
          { value: "user-1", attributeKey: { key: "userId" } },
        ],
      },
      { id: "contactBob", attributes: [] },
    ] as never);

    const labels = await getSurveyInviteContactLabels("survey1", ["contactAda", "contactBob", "contactAda"]);

    expect(labels).toEqual([
      { id: "contactAda", email: "ada@example.com", userId: "user-1" },
      { id: "contactBob", email: null, userId: null },
    ]);
    const { where } = prisma.contact.findMany.mock.calls[0][0] as { where: unknown };
    expect(where).toEqual({
      id: { in: ["contactAda", "contactBob"] },
      surveyInvites: { some: { surveyId: "survey1" } },
    });
  });
});
