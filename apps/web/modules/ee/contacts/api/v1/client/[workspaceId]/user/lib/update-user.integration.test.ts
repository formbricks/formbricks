import { randomBytes, randomInt } from "node:crypto";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import {
  createWorkspaceOnContactDirectory,
  createWorkspaceWithContactDirectory,
} from "@/integration/contact-directory-fixture";
import { resetDb } from "@/integration/reset-db";
import { updateAttributes } from "@/modules/ee/contacts/lib/attributes";
import { ContactDirectoryMissingError } from "@/modules/ee/contacts/lib/contact-directory";
import * as bulkAttributes from "@/modules/ee/contacts/lib/directory-contact-bulk-sql";
import { updateUser } from "./update-user";

/**
 * ENG-7493: SDK identify (`setUserId`, `setAttribute(s)`) finds and creates contacts in the workspace's
 * contact directory. Real Postgres, because the behaviour lives in the directory unique key, the
 * rolling-deploy trigger and the relation filters, none of which a mock can show.
 */

const USER_ID = "eng-7493-user";

beforeEach(async () => {
  await resetDb();
});

const createOrganization = async () =>
  (await prisma.organization.create({ data: { name: "ENG-7493 org" }, select: { id: true } })).id;

/** The `userId` key as the migration leaves it: created by the workspace, its directory filled in. */
const createMigratedUserIdKey = (workspaceId: string) =>
  prisma.contactAttributeKey.create({
    data: { key: "userId", name: "User Id", type: "default", isUnique: true, workspaceId },
  });

/** The default keys of a directory made after the upgrade: on the directory, with no workspace (decision 25). */
const createDirectoryDefaultKeys = (directoryId: string) =>
  prisma.contactAttributeKey.createMany({
    data: ["userId", "email"].map((key) => ({ key, name: key, type: "default" as const, directoryId })),
  });

describe("updateUser through the contact directory", () => {
  test("a migrated workspace's identify returns what it did before", async () => {
    const organizationId = await createOrganization();
    const { workspaceId, directoryId } = await createWorkspaceWithContactDirectory(organizationId);
    await createMigratedUserIdKey(workspaceId);

    const first = await updateUser(workspaceId, USER_ID, "desktop");
    const contact = await prisma.contact.findFirstOrThrow({
      select: { id: true, workspaceId: true, directoryId: true },
    });

    expect(first.state.data).toEqual({
      contactId: contact.id,
      userId: USER_ID,
      segments: [],
      displays: [],
      responses: [],
      lastDisplayAt: null,
      language: undefined,
    });
    expect(first.messages).toBeUndefined();
    expect(first.errors).toBeUndefined();
    expect(contact).toEqual({ id: contact.id, workspaceId, directoryId });

    // A repeat identify finds the same contact; `de` is stored canonically and echoed in its legacy form.
    const second = await updateUser(workspaceId, USER_ID, "desktop", { language: "de" });

    expect(second.state.data).toEqual({ ...first.state.data, language: "de" });
    expect(await prisma.contact.count()).toBe(1);
  });

  test("the same userId from two workspaces of a shared directory is one contact", async () => {
    const organizationId = await createOrganization();
    const { workspaceId, directoryId } = await createWorkspaceWithContactDirectory(organizationId);
    await createMigratedUserIdKey(workspaceId);
    const secondWorkspaceId = await createWorkspaceOnContactDirectory(organizationId, directoryId);

    const fromFirst = await updateUser(workspaceId, USER_ID, "desktop");
    const fromSecond = await updateUser(secondWorkspaceId, USER_ID, "phone");

    expect(fromSecond.state.data?.contactId).toBe(fromFirst.state.data?.contactId);
    // The contact keeps the workspace it was created from.
    expect(await prisma.contact.findMany({ select: { workspaceId: true, directoryId: true } })).toEqual([
      { workspaceId, directoryId },
    ]);
  });

  test("in a shared directory the SDK gets only its own workspace's displays and responses", async () => {
    const organizationId = await createOrganization();
    const { workspaceId, directoryId } = await createWorkspaceWithContactDirectory(organizationId);
    await createMigratedUserIdKey(workspaceId);
    const secondWorkspaceId = await createWorkspaceOnContactDirectory(organizationId, directoryId);
    const { contactId } = (await updateUser(workspaceId, USER_ID, "desktop")).state.data ?? {};
    const createSurvey = async (surveyWorkspaceId: string) =>
      (
        await prisma.survey.create({
          data: { name: "Survey", type: "app", status: "inProgress", workspaceId: surveyWorkspaceId },
          select: { id: true },
        })
      ).id;
    const ownSurveyId = await createSurvey(secondWorkspaceId);
    const otherSurveyId = await createSurvey(workspaceId);
    const ownDisplayAt = new Date("2026-01-01T00:00:00Z");
    await prisma.display.create({ data: { surveyId: ownSurveyId, contactId, createdAt: ownDisplayAt } });
    // The other workspace's display is newer, so it would win `lastDisplayAt` if it leaked.
    await prisma.display.create({
      data: { surveyId: otherSurveyId, contactId, createdAt: new Date("2026-02-01T00:00:00Z") },
    });
    for (const surveyId of [ownSurveyId, otherSurveyId]) {
      await prisma.response.create({ data: { surveyId, contactId, finished: true, data: {} } });
    }

    const { state } = await updateUser(secondWorkspaceId, USER_ID, "desktop");

    expect(state.data?.displays).toEqual([{ surveyId: ownSurveyId, createdAt: ownDisplayAt }]);
    expect(state.data?.responses).toEqual([ownSurveyId]);
    expect(state.data?.lastDisplayAt).toEqual(ownDisplayAt);
  });

  // Decision 12: a directory made in settings has default keys with no workspace; the old
  // (key, workspaceId) connect would fail for every one of its workspaces.
  test("connects the directory's default userId key, which has no workspace", async () => {
    const organizationId = await createOrganization();
    const { workspaceId, directoryId } = await createWorkspaceWithContactDirectory(organizationId);
    await createDirectoryDefaultKeys(directoryId);

    const result = await updateUser(workspaceId, USER_ID, "desktop", { email: "first@example.com" });

    expect(result.state.data?.userId).toBe(USER_ID);
    const attributes = await prisma.contactAttribute.findMany({
      where: { contactId: result.state.data?.contactId ?? "" },
      select: { value: true, attributeKey: { select: { key: true, workspaceId: true } } },
      orderBy: { attributeKey: { key: "asc" } },
    });
    expect(attributes).toEqual([
      { value: "first@example.com", attributeKey: { key: "email", workspaceId: null } },
      { value: USER_ID, attributeKey: { key: "userId", workspaceId: null } },
    ]);
  });

  test("a new key from setAttribute(s) is created on the directory, with the sending workspace as origin", async () => {
    const organizationId = await createOrganization();
    const { workspaceId, directoryId } = await createWorkspaceWithContactDirectory(organizationId);
    await createMigratedUserIdKey(workspaceId);
    const secondWorkspaceId = await createWorkspaceOnContactDirectory(organizationId, directoryId);
    await updateUser(workspaceId, USER_ID, "desktop");

    const result = await updateUser(secondWorkspaceId, USER_ID, "desktop", { plan: "pro" });

    expect(result.errors).toBeUndefined();
    expect(
      await prisma.contactAttributeKey.findMany({
        where: { key: "plan" },
        select: { directoryId: true, workspaceId: true },
      })
    ).toEqual([{ directoryId, workspaceId: secondWorkspaceId }]);

    // The first workspace sees and reuses that key instead of creating its own.
    await updateUser(workspaceId, USER_ID, "desktop", { plan: "enterprise" });
    expect(await prisma.contactAttributeKey.count({ where: { key: "plan" } })).toBe(1);
    expect(
      await prisma.contactAttribute.findMany({
        where: { attributeKey: { key: "plan" } },
        select: { value: true },
      })
    ).toEqual([{ value: "enterprise" }]);
  });

  test("the email and userId checks count contacts across the whole directory", async () => {
    const organizationId = await createOrganization();
    const { workspaceId, directoryId } = await createWorkspaceWithContactDirectory(organizationId);
    await createDirectoryDefaultKeys(directoryId);
    const secondWorkspaceId = await createWorkspaceOnContactDirectory(organizationId, directoryId);
    await updateUser(workspaceId, "owner-of-the-email", "desktop", { email: "taken@example.com" });
    const other = await updateUser(secondWorkspaceId, USER_ID, "desktop");
    const otherContactId = other.state.data?.contactId ?? "";

    const result = await updateAttributes(otherContactId, USER_ID, secondWorkspaceId, {
      email: "taken@example.com",
      userId: "owner-of-the-email",
    });

    expect(result.messages?.map(({ code }) => code)).toEqual(
      expect.arrayContaining(["email_already_exists", "userid_already_exists"])
    );
    expect(
      await prisma.contactAttribute.count({
        where: { contactId: otherContactId, attributeKey: { key: "email" } },
      })
    ).toBe(0);
  });

  test("a workspace with no directory gets the no-directory error and nothing is created", async () => {
    const organizationId = await createOrganization();
    const workspace = await prisma.workspace.create({
      data: { name: "No directory", organizationId },
      select: { id: true },
    });

    await expect(updateUser(workspace.id, USER_ID, "desktop", { plan: "pro" })).rejects.toThrow(
      ContactDirectoryMissingError
    );
    expect(await prisma.contact.count()).toBe(0);
    expect(await prisma.contactAttributeKey.count()).toBe(0);
  });
});

/**
 * ENG-7955: identify hands the attributes it loaded to `updateAttributes`, which writes only the values
 * that differ from what is stored. Each skipped upsert is a row lock the transaction no longer takes.
 */
describe("updateUser writes only the attribute values that changed", () => {
  // Ten attributes as the SDK sends them: strings, numbers and an ISO date.
  const TEN_ATTRIBUTES = {
    email: "ten@example.com",
    plan: "pro",
    company: "Formbricks",
    role: "admin",
    country: "DE",
    seats: 12,
    mrr: 99.5,
    logins: 3,
    score: 0,
    signed_up_at: "2026-01-01T00:00:00.000Z",
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const setUpContactWithTenAttributes = async () => {
    const organizationId = await createOrganization();
    const { workspaceId, directoryId } = await createWorkspaceWithContactDirectory(organizationId);
    await createDirectoryDefaultKeys(directoryId);
    const first = await updateUser(workspaceId, USER_ID, "desktop", TEN_ATTRIBUTES);
    expect(first.errors).toBeUndefined();
    const contactId = first.state.data?.contactId ?? "";
    return { workspaceId, contactId, first };
  };

  const readUpdatedAt = async (contactId: string) =>
    Object.fromEntries(
      (
        await prisma.contactAttribute.findMany({
          where: { contactId },
          select: { updatedAt: true, attributeKey: { select: { key: true } } },
        })
      ).map(({ attributeKey, updatedAt }) => [attributeKey.key, updatedAt.getTime()])
    );

  test("an identify with every attribute unchanged runs no contactAttribute upsert", async () => {
    const { workspaceId, contactId, first } = await setUpContactWithTenAttributes();
    const before = await readUpdatedAt(contactId);
    const upsert = vi.spyOn(bulkAttributes, "upsertAttributesInBatches");

    const repeat = await updateUser(workspaceId, USER_ID, "desktop", TEN_ATTRIBUTES);

    expect(upsert).not.toHaveBeenCalled();
    expect(await readUpdatedAt(contactId)).toEqual(before);
    // The response is what it was.
    expect(repeat.state.data).toEqual(first.state.data);
    expect(repeat.messages).toBeUndefined();
    expect(repeat.errors).toBeUndefined();
  });

  test("an identify writes multiple changed values in one batch", async () => {
    const { workspaceId, contactId } = await setUpContactWithTenAttributes();
    const before = await readUpdatedAt(contactId);
    const upsert = vi.spyOn(bulkAttributes, "upsertAttributesInBatches");

    await updateUser(workspaceId, USER_ID, "desktop", { ...TEN_ATTRIBUTES, seats: 13, country: "US" });

    expect(upsert).toHaveBeenCalledTimes(1);
    const after = await readUpdatedAt(contactId);
    const rewritten = Object.keys(after).filter((key) => after[key] !== before[key]);
    expect(rewritten.toSorted()).toEqual(["country", "seats"]);
    expect(
      await prisma.contactAttribute.findFirst({
        where: { contactId, attributeKey: { key: "seats" } },
        select: { value: true, valueNumber: true },
      })
    ).toEqual({ value: "13", valueNumber: 13 });
  });

  test("a new key is still created next to unchanged values", async () => {
    const { workspaceId, contactId } = await setUpContactWithTenAttributes();
    const upsert = vi.spyOn(bulkAttributes, "upsertAttributesInBatches");

    const result = await updateUser(workspaceId, USER_ID, "desktop", { ...TEN_ATTRIBUTES, team: "core" });

    expect(upsert).toHaveBeenCalledExactlyOnceWith(expect.anything(), [
      expect.objectContaining({ contactId, value: "core" }),
    ]);
    expect(result.messages).toEqual(["Created new attribute 'team' with type 'string'"]);
    expect(
      await prisma.contactAttribute.findFirst({
        where: { contactId, attributeKey: { key: "team" } },
        select: { value: true },
      })
    ).toEqual({ value: "core" });
  });

  test("a value whose stored type differs from what the write would set counts as changed", async () => {
    const { workspaceId, contactId } = await setUpContactWithTenAttributes();
    // "role" was created as a string key; a later change makes it a number key while the stored row
    // still has no valueNumber. The text matches, the typed column does not.
    await prisma.contactAttribute.updateMany({
      where: { contactId, attributeKey: { key: "role" } },
      data: { value: "7", valueNumber: null },
    });
    await prisma.contactAttributeKey.updateMany({ where: { key: "role" }, data: { dataType: "number" } });
    const upsert = vi.spyOn(bulkAttributes, "upsertAttributesInBatches");

    await updateUser(workspaceId, USER_ID, "desktop", { ...TEN_ATTRIBUTES, role: 7 });

    expect(upsert).toHaveBeenCalledTimes(1);
    expect(
      await prisma.contactAttribute.findFirst({
        where: { contactId, attributeKey: { key: "role" } },
        select: { value: true, valueNumber: true },
      })
    ).toEqual({ value: "7", valueNumber: 7 });
  });
});

/**
 * ENG-1744: `ContactAttribute.value` sits under a B-tree index on `(attributeKeyId, value)`, whose entries
 * Postgres caps at about 2,704 bytes. A long incompressible value (random hex, as `openssl rand -hex 4500`
 * makes) overflowed it, and the whole identify call failed with "index row requires N bytes".
 */
describe("updateUser with values past the 500-character cap", () => {
  /** Random, so Postgres can't compress it under the index cap: `openssl rand -hex <length / 2>`. */
  const randomHex = (length: number) =>
    randomBytes(Math.ceil(length / 2))
      .toString("hex")
      .slice(0, length);
  /** Random four-byte characters (U+10000 to U+10FFFF), the widest UTF-8 a character can take. */
  const randomFourByteCharacters = (count: number) =>
    Array.from({ length: count }, () => String.fromCodePoint(0x10000 + randomInt(0x100000))).join("");

  const setUp = async () => {
    const organizationId = await createOrganization();
    const { workspaceId, directoryId } = await createWorkspaceWithContactDirectory(organizationId);
    await createDirectoryDefaultKeys(directoryId);
    const first = await updateUser(workspaceId, USER_ID, "desktop", { plan: "free" });
    return { workspaceId, contactId: first.state.data?.contactId ?? "" };
  };

  const storedValues = async (contactId: string) =>
    Object.fromEntries(
      (
        await prisma.contactAttribute.findMany({
          where: { contactId },
          select: { value: true, attributeKey: { select: { key: true } } },
        })
      ).map(({ attributeKey, value }) => [attributeKey.key, value])
    );

  test("truncates a 9,000-character incompressible value, on a new key and an existing one, and keeps the rest", async () => {
    const { workspaceId, contactId } = await setUp();
    const onNewKey = randomHex(9000);
    const onExistingKey = randomHex(9000);

    const result = await updateUser(workspaceId, USER_ID, "desktop", {
      token: onNewKey,
      plan: onExistingKey,
      company: "Formbricks",
    });

    expect(result.errors).toBeUndefined();
    expect(await storedValues(contactId)).toEqual({
      userId: USER_ID,
      token: onNewKey.slice(0, 500),
      plan: onExistingKey.slice(0, 500),
      company: "Formbricks",
    });
  });

  test("stores 500 random four-byte characters as they are, and cuts the 501st", async () => {
    const { workspaceId, contactId } = await setUp();
    const atCap = randomFourByteCharacters(500);
    const overCap = randomFourByteCharacters(501);

    await updateUser(workspaceId, USER_ID, "desktop", { at_cap: atCap, over_cap: overCap });

    const stored = await storedValues(contactId);
    expect(stored.at_cap).toBe(atCap);
    expect(stored.over_cap).toBe(Array.from(overCap).slice(0, 500).join(""));
  });

  test("identifies a 500-character incompressible userId", async () => {
    const organizationId = await createOrganization();
    const { workspaceId, directoryId } = await createWorkspaceWithContactDirectory(organizationId);
    await createDirectoryDefaultKeys(directoryId);
    const userId = randomHex(500);

    const result = await updateUser(workspaceId, userId, "desktop");

    expect(result.state.data?.userId).toBe(userId);
    expect(await storedValues(result.state.data?.contactId ?? "")).toEqual({ userId });
  });

  test("creates a contact with a 255-character email", async () => {
    const { workspaceId } = await setUp();
    const email = `${"e".repeat(243)}@example.com`;

    const result = await updateUser(workspaceId, "new-user", "desktop", { email });

    expect(await storedValues(result.state.data?.contactId ?? "")).toMatchObject({ email });
  });

  test("refuses a new 256-character email before creating the contact", async () => {
    const { workspaceId } = await setUp();
    const email = `${"e".repeat(244)}@example.com`;

    await expect(updateUser(workspaceId, "new-user", "desktop", { email })).rejects.toThrow(
      "email must be at most 255 characters"
    );
    expect(await prisma.contact.count({ where: { workspaceId } })).toBe(1);
  });

  test("refuses a 9,000-character incompressible userId or email before writing anything", async () => {
    const { workspaceId, contactId } = await setUp();
    const before = await storedValues(contactId);

    await expect(
      updateAttributes(contactId, USER_ID, workspaceId, { userId: randomHex(9000), plan: "pro" })
    ).rejects.toThrow("userId must be at most 500 characters");
    await expect(
      updateAttributes(contactId, USER_ID, workspaceId, {
        email: `${randomHex(9000)}@example.com`,
        plan: "pro",
      })
    ).rejects.toThrow("email must be at most 500 characters");

    expect(await storedValues(contactId)).toEqual(before);
    expect(await prisma.contact.count()).toBe(1);
  });
});
