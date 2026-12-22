import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { MemberAttributeWriteTargetGoneError } from "./errors";
import {
  applyMemberAttributeWrites,
  copyInviteAttributeValuesToMembership,
  listMemberAttributeRows,
  matchEmailsInOrganization,
  readInviteAttributeValues,
} from "./service";

vi.mock("server-only", () => ({}));

const ORG = "org_1";
const t0 = new Date("2026-01-01T00:00:00.000Z");

const key = (id: string, keyName: string) => ({
  id,
  key: keyName,
  label: keyName.toUpperCase(),
  description: null,
  createdAt: t0,
  updatedAt: t0,
});

const runTransactionsInline = () => {
  prisma.$transaction.mockImplementation(((fn: (tx: typeof prisma) => unknown) => fn(prisma)) as never);
};

beforeEach(() => {
  runTransactionsInline();
});

describe("listMemberAttributeRows", () => {
  const member = (userId: string) => ({
    userId,
    role: "member",
    user: { name: userId, email: `${userId}@example.com` },
    attributeValues: [
      { attributeKeyId: "k1", value: "Sweden" },
      { attributeKeyId: "k1", value: "Norway" },
      { attributeKeyId: "k_gone", value: "x" },
    ],
  });
  const invite = (id: string) => ({
    id,
    name: null,
    email: `${id}@example.com`,
    role: "member",
    attributeValues: [{ attributeKeyId: "k1", value: "Finland" }],
  });

  beforeEach(() => {
    prisma.memberAttributeKey.findMany.mockResolvedValue([key("k1", "country")] as never);
  });

  test("returns a member cursor when more members remain", async () => {
    prisma.membership.findMany.mockResolvedValue([member("u1"), member("u2"), member("u3")] as never);

    const { rows, nextCursor } = await listMemberAttributeRows(ORG, { limit: 2, cursor: null });

    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual({
      type: "member",
      userId: "u1",
      name: "u1",
      email: "u1@example.com",
      role: "member",
      attributes: { country: ["Sweden", "Norway"] },
    });
    expect(nextCursor).toEqual({ phase: "member", id: "u2" });
    expect(prisma.invite.findMany).not.toHaveBeenCalled();
  });

  test("moves to invites on the next page when members fill the page exactly", async () => {
    prisma.membership.findMany.mockResolvedValue([member("u1"), member("u2")] as never);

    const result = await listMemberAttributeRows(ORG, { limit: 2, cursor: null });

    expect(result.nextCursor).toEqual({ phase: "invite", id: "" });
    expect(prisma.invite.findMany).not.toHaveBeenCalled();
  });

  test("fills the rest of the page with pending invites and filters by search", async () => {
    prisma.membership.findMany.mockResolvedValue([member("u1")] as never);
    prisma.invite.findMany.mockResolvedValue([invite("i1"), invite("i2"), invite("i3")] as never);

    const { rows, nextCursor } = await listMemberAttributeRows(ORG, {
      limit: 3,
      cursor: { phase: "member", id: "u0" },
      search: " anna ",
    });

    expect(rows.map((row) => row.type)).toEqual(["member", "invite", "invite"]);
    expect(rows[1]).toEqual({
      type: "invite",
      inviteId: "i1",
      name: null,
      email: "i1@example.com",
      role: "member",
      attributes: { country: ["Finland"] },
    });
    expect(nextCursor).toEqual({ phase: "invite", id: "i2" });
    const nameOrEmail = [
      { name: { contains: "anna", mode: "insensitive" } },
      { email: { contains: "anna", mode: "insensitive" } },
    ];
    expect(prisma.membership.findMany.mock.calls[0][0]?.where).toEqual({
      organizationId: ORG,
      userId: { gt: "u0" },
      user: { OR: nameOrEmail },
    });
    expect(prisma.invite.findMany.mock.calls[0][0]?.where).toEqual({
      organizationId: ORG,
      acceptorId: null,
      OR: nameOrEmail,
    });
    expect(prisma.invite.findMany.mock.calls[0][0]?.take).toBe(3);
  });

  test("groups values of a key named like an Object.prototype property", async () => {
    prisma.memberAttributeKey.findMany.mockResolvedValue([key("k1", "constructor")] as never);
    prisma.membership.findMany.mockResolvedValue([member("u1")] as never);
    prisma.invite.findMany.mockResolvedValue([]);

    const { rows } = await listMemberAttributeRows(ORG, { limit: 5, cursor: null });

    expect(rows[0].attributes).toEqual({ constructor: ["Sweden", "Norway"] });
  });

  test("continues invites after the cursor and ends without one", async () => {
    prisma.invite.findMany.mockResolvedValue([invite("i5")] as never);

    const { rows, nextCursor } = await listMemberAttributeRows(ORG, {
      limit: 5,
      cursor: { phase: "invite", id: "i4" },
    });

    expect(rows).toHaveLength(1);
    expect(nextCursor).toBeNull();
    expect(prisma.membership.findMany).not.toHaveBeenCalled();
    expect(prisma.invite.findMany.mock.calls[0][0]?.where).toEqual({
      organizationId: ORG,
      acceptorId: null,
      id: { gt: "i4" },
    });
  });
});

describe("matchEmailsInOrganization", () => {
  test("returns an empty map without querying for no emails", async () => {
    expect(await matchEmailsInOrganization(ORG, [])).toEqual(new Map());
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  test("groups invites per email and lets a member win over an invite", async () => {
    prisma.$queryRaw
      .mockResolvedValueOnce([{ userId: "u1", email: "anna@example.com" }] as never)
      .mockResolvedValueOnce([
        { id: "i1", email: "anna@example.com" },
        { id: "i2", email: "ben@example.com" },
        { id: "i3", email: "ben@example.com" },
      ] as never);

    const matches = await matchEmailsInOrganization(ORG, [
      " Anna@Example.com",
      "ben@example.com",
      "BEN@example.com",
    ]);

    expect(matches.get("anna@example.com")).toEqual({
      target: "member",
      userId: "u1",
      email: "anna@example.com",
    });
    expect(matches.get("ben@example.com")).toEqual({
      target: "invite",
      inviteIds: ["i2", "i3"],
      email: "ben@example.com",
    });
    expect(matches.size).toBe(2);
  });
});

describe("applyMemberAttributeWrites", () => {
  // The lock queries find every requested row unless a test says otherwise.
  beforeEach(() => {
    prisma.$queryRaw.mockImplementation(((strings: TemplateStringsArray, _org: string, ids: string[]) =>
      Promise.resolve(
        strings.join("").includes('FROM "Membership"')
          ? ids.map((userId) => ({ userId }))
          : ids.map((id) => ({ id }))
      )) as never);
  });

  test("does nothing when no row names a key", async () => {
    await applyMemberAttributeWrites(ORG, [{ target: "member", userId: "u1", valuesByKeyId: new Map() }]);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  test("replaces the named keys of members and invites, scoped by the organization", async () => {
    await applyMemberAttributeWrites(ORG, [
      { target: "member", userId: "u1", valuesByKeyId: new Map([["k1", ["Sweden"]]]) },
      { target: "invite", inviteId: "i1", valuesByKeyId: new Map([["k1", ["Norway"]]]) },
    ]);

    expect(prisma.memberAttributeValue.deleteMany).toHaveBeenCalledWith({
      where: { organizationId: ORG, OR: [{ userId: "u1", attributeKeyId: { in: ["k1"] } }] },
    });
    expect(prisma.inviteAttributeValue.deleteMany).toHaveBeenCalledWith({
      where: { invite: { organizationId: ORG }, OR: [{ inviteId: "i1", attributeKeyId: { in: ["k1"] } }] },
    });
    const memberData = prisma.memberAttributeValue.createMany.mock.calls[0][0]?.data;
    expect(memberData).toEqual([
      expect.objectContaining({ organizationId: ORG, userId: "u1", attributeKeyId: "k1", value: "Sweden" }),
    ]);
    const inviteData = prisma.inviteAttributeValue.createMany.mock.calls[0][0]?.data;
    expect(inviteData).toEqual([
      expect.objectContaining({ inviteId: "i1", attributeKeyId: "k1", value: "Norway" }),
    ]);
  });

  test("locks the targets in a fixed order and deletes once per table for the whole batch", async () => {
    await applyMemberAttributeWrites(ORG, [
      { target: "member", userId: "u2", valuesByKeyId: new Map([["k1", ["Sweden"]]]) },
      { target: "member", userId: "u1", valuesByKeyId: new Map([["k2", []]]) },
      { target: "invite", inviteId: "i2", valuesByKeyId: new Map([["k1", ["Norway"]]]) },
      { target: "invite", inviteId: "i1", valuesByKeyId: new Map([["k1", ["Denmark"]]]) },
    ]);

    const lockCalls = prisma.$queryRaw.mock.calls;
    expect(lockCalls).toHaveLength(2);
    // The row-lock order is the query's ORDER BY, not the order of the ids passed to ANY().
    const memberLock = (lockCalls[0][0] as TemplateStringsArray).join("");
    expect(memberLock).toContain('FROM "Membership"');
    expect(memberLock).toMatch(/ORDER BY "userId"\s+FOR UPDATE/);
    expect(lockCalls[0].slice(1)).toEqual([ORG, ["u1", "u2"]]);
    const inviteLock = (lockCalls[1][0] as TemplateStringsArray).join("");
    expect(inviteLock).toContain('FROM "Invite"');
    expect(inviteLock).toMatch(/ORDER BY "id"\s+FOR UPDATE/);
    expect(lockCalls[1].slice(1)).toEqual([ORG, ["i1", "i2"]]);
    expect(prisma.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(
      prisma.memberAttributeValue.deleteMany.mock.invocationCallOrder[0]
    );
    expect(prisma.memberAttributeValue.deleteMany).toHaveBeenCalledTimes(1);
    expect(prisma.memberAttributeValue.deleteMany).toHaveBeenCalledWith({
      where: {
        organizationId: ORG,
        OR: [
          { userId: "u2", attributeKeyId: { in: ["k1"] } },
          { userId: "u1", attributeKeyId: { in: ["k2"] } },
        ],
      },
    });
    expect(prisma.inviteAttributeValue.deleteMany).toHaveBeenCalledTimes(1);
  });

  test.each([
    ["member", { target: "member" as const, userId: "u2", valuesByKeyId: new Map([["k1", []]]) }],
    ["invite", { target: "invite" as const, inviteId: "i2", valuesByKeyId: new Map([["k1", []]]) }],
  ])("rolls the batch back when a %s target is gone by the time it is locked", async (_label, gone) => {
    prisma.$queryRaw.mockImplementation(((strings: TemplateStringsArray) =>
      Promise.resolve(
        strings.join("").includes('FROM "Membership"') ? [{ userId: "u1" }] : [{ id: "i1" }]
      )) as never);

    await expect(
      applyMemberAttributeWrites(ORG, [
        { target: "member", userId: "u1", valuesByKeyId: new Map([["k1", ["Sweden"]]]) },
        { target: "invite", inviteId: "i1", valuesByKeyId: new Map([["k1", ["Norway"]]]) },
        gone,
      ])
    ).rejects.toBeInstanceOf(MemberAttributeWriteTargetGoneError);
    expect(prisma.memberAttributeValue.deleteMany).not.toHaveBeenCalled();
    expect(prisma.inviteAttributeValue.deleteMany).not.toHaveBeenCalled();
    expect(prisma.memberAttributeValue.createMany).not.toHaveBeenCalled();
  });

  test("clears a key given an empty list without inserting", async () => {
    await applyMemberAttributeWrites(ORG, [
      { target: "member", userId: "u1", valuesByKeyId: new Map([["k1", []]]) },
    ]);
    expect(prisma.memberAttributeValue.deleteMany).toHaveBeenCalled();
    expect(prisma.memberAttributeValue.createMany).not.toHaveBeenCalled();
    expect(prisma.inviteAttributeValue.createMany).not.toHaveBeenCalled();
  });
});

describe("invite values", () => {
  test("reads only values whose key belongs to the invite's organization", async () => {
    prisma.inviteAttributeValue.findMany.mockResolvedValue([]);
    await readInviteAttributeValues({ inviteId: "i1", organizationId: ORG });
    const lock = prisma.$queryRaw.mock.calls[0];
    expect((lock[0] as TemplateStringsArray).join("")).toContain("FOR UPDATE");
    expect(lock.slice(1)).toEqual(["i1", ORG]);
    expect(prisma.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(
      prisma.inviteAttributeValue.findMany.mock.invocationCallOrder[0]
    );
    expect(prisma.inviteAttributeValue.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { inviteId: "i1", invite: { organizationId: ORG }, attributeKey: { organizationId: ORG } },
      })
    );
  });

  test("copies nothing when the invite holds no values", async () => {
    prisma.inviteAttributeValue.findMany.mockResolvedValue([]);
    expect(
      await copyInviteAttributeValuesToMembership({ inviteId: "i1", organizationId: ORG, userId: "u1" })
    ).toBe(0);
    expect(prisma.memberAttributeValue.createMany).not.toHaveBeenCalled();
  });

  test("copies values read earlier onto the membership", async () => {
    prisma.memberAttributeValue.createMany.mockResolvedValue({ count: 1 });
    const values = [{ attributeKeyId: "k1", value: "Sweden", normalizedValue: "sweden" }];

    expect(
      await copyInviteAttributeValuesToMembership({
        inviteId: "i1",
        organizationId: ORG,
        userId: "u1",
        values,
      })
    ).toBe(1);
    expect(prisma.inviteAttributeValue.findMany).not.toHaveBeenCalled();
    expect(prisma.memberAttributeValue.createMany).toHaveBeenCalledWith({
      data: [{ ...values[0], organizationId: ORG, userId: "u1" }],
      skipDuplicates: true,
    });
  });
});
