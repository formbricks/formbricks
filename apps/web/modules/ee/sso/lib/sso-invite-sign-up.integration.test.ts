import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import type { TOrganizationRole } from "@formbricks/types/memberships";
import { type TOidcProvider, startOidcProvider } from "@/integration/oidc-provider";
import { lockUserRow, startWhileLocked } from "@/integration/postgres-locks";
import { resetDb } from "@/integration/reset-db";
import { applySetCookies } from "@/integration/set-cookies";

/**
 * ENG-8359: an invite used through an SSO sign-up is spent by it, on every path that provisions the
 * membership, so the same link cannot let the person back in after they are removed.
 *
 * The sign-up is the real one: the auth route, Better Auth, our hooks, Postgres, Redis and SpiceDB, against
 * a loopback identity provider. Only the license and the instance's configuration are faked, and
 * `createMembership` is wrapped so that a test can commit from another session right before it runs.
 */

const idp = vi.hoisted(() => ({ issuer: "", clientId: "", clientSecret: "" }));
const instance = vi.hoisted(() => ({
  multiOrg: false,
  defaultOrganizationId: undefined as string | undefined,
  skipInvite: false,
  defaultTeamId: undefined as string | undefined,
}));
/** Runs once, right before the sign-up's `createMembership`: another session's commit at that moment. */
const beforeMembershipWrite = vi.hoisted(() => ({ run: undefined as (() => Promise<unknown>) | undefined }));

// The sign-up reads the request's locale and attribution cookie, which only Next.js provides.
vi.mock("next/headers", async () => (await import("@/integration/next-headers")).nextHeadersMock);
vi.mock("next/server", async (importOriginal) =>
  (await import("@/integration/after")).withAfterMock(await importOriginal<typeof import("next/server")>())
);
vi.mock("@/lib/constants", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/constants")>()),
  ENTERPRISE_LICENSE_KEY: "integration-license",
  OIDC_OAUTH_ENABLED: true,
  OIDC_ISSUER: idp.issuer,
  OIDC_CLIENT_ID: idp.clientId,
  OIDC_CLIENT_SECRET: idp.clientSecret,
  get DEFAULT_ORGANIZATION_ID() {
    return instance.defaultOrganizationId;
  },
  get SKIP_INVITE_FOR_SSO() {
    return instance.skipInvite;
  },
  get DEFAULT_TEAM_ID() {
    return instance.defaultTeamId;
  },
}));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsSsoEnabled: vi.fn().mockResolvedValue(true),
  getIsMultiOrgEnabled: vi.fn(() => Promise.resolve(instance.multiOrg)),
  getAccessControlPermission: vi.fn().mockResolvedValue(true),
}));

vi.mock("@/lib/membership/service", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/membership/service")>();
  const createMembership: typeof original.createMembership = async (...args) => {
    const run = beforeMembershipWrite.run;
    beforeMembershipWrite.run = undefined;
    await run?.();
    return original.createMembership(...args);
  };
  return { ...original, createMembership };
});

const EMAIL = "in_vitee@example.com";
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

let provider: TOidcProvider;
let GET: (request: Request) => Promise<Response>;
let POST: (request: Request) => Promise<Response>;
let origin: string;

beforeAll(async () => {
  provider = await startOidcProvider();
  idp.issuer = provider.issuer;
  idp.clientId = provider.clientId;
  idp.clientSecret = provider.clientSecret;
  // Imported once the provider listens, so the `openid` provider is registered with its values.
  const { getSsoCallbackUrl } = await import("@/modules/auth/lib/oauth-urls");
  origin = new URL(getSsoCallbackUrl("openid")).origin;
  ({ GET, POST } = await import("@/app/api/auth/[...all]/route"));
});

afterAll(async () => {
  await provider?.close();
  await resetDb();
});

beforeEach(async () => {
  await resetDb();
  provider.reset();
  provider.setSubject({ sub: "sub-8359", email: EMAIL, name: "Invitee" });
  instance.multiOrg = false;
  instance.defaultOrganizationId = undefined;
  instance.skipInvite = false;
  instance.defaultTeamId = undefined;
  beforeMembershipWrite.run = undefined;
});

const createInvite = (organizationId: string, creatorId: string, data: object = {}) =>
  prisma.invite.create({
    data: {
      email: EMAIL,
      organizationId,
      creatorId,
      role: "member",
      expiresAt: new Date(Date.now() + WEEK_MS),
      ...data,
    },
  });

/** An organization with an administrator, and an invite that grants `role`, a team and an attribute value. */
const seedInvite = async (role: TOrganizationRole) => {
  const admin = await prisma.user.create({
    data: { email: "admin@example.com", name: "Admin", emailVerified: true },
  });
  const organization = await prisma.organization.create({ data: { name: "Org" } });
  await prisma.membership.create({
    data: { userId: admin.id, organizationId: organization.id, role: "owner", accepted: true },
  });
  const team = await prisma.team.create({ data: { name: "Team", organizationId: organization.id } });
  const region = await prisma.memberAttributeKey.create({
    data: { organizationId: organization.id, key: "region", label: "Region" },
  });
  const invite = await createInvite(organization.id, admin.id, {
    role,
    teamIds: [team.id],
    attributeValues: { create: { attributeKeyId: region.id, value: "Berlin", normalizedValue: "berlin" } },
  });
  const { createInviteToken } = await import("@/lib/jwt");
  const token = createInviteToken(invite.id, EMAIL, { expiresIn: "7d" });
  return { admin, organization, team, invite, token };
};

/** Signs up at the IdP from the invite's link, as the sign-up form does, and follows the redirects. */
const signUpWithSso = async (token: string) => {
  const started = await POST(
    new Request(`${origin}/api/auth/sign-in/social`, {
      method: "POST",
      headers: { "content-type": "application/json", origin },
      body: JSON.stringify({
        provider: "openid",
        callbackURL: `${origin}/invite?token=${token}`,
        errorCallbackURL: "/auth/login",
      }),
    })
  );
  const cookie = applySetCookies("", started.headers);
  const { url } = (await started.json()) as { url: string };
  const atProvider = await fetch(url, { redirect: "manual" });
  const callback = await GET(new Request(atProvider.headers.get("location") ?? "", { headers: { cookie } }));
  const landed = new URL(callback.headers.get("location") ?? "", origin);
  const sessionCookies = callback.headers
    .getSetCookie()
    .filter((setCookie) => /^[^=]*session_token=[^;]+/.test(setCookie));
  const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } });
  return { userId: user.id, landedOn: landed.pathname, sessionCookies };
};

const acceptInvite = async (userId: string, token: string): Promise<number> => {
  const { acceptInviteOperation } = await import("@/app/api/internal/invites/acceptances/lib/operations");
  const response = await acceptInviteOperation({
    authentication: { user: { id: userId } } as never,
    body: { token },
    requestId: "req",
  });
  return response.status;
};

const removeMember = async (userId: string, organizationId: string, actorId: string) => {
  const { deleteMembership } = await import("@/modules/organization/settings/teams/lib/membership");
  await deleteMembership(userId, organizationId, actorId);
};

const readAccess = async (userId: string, organizationId: string) => ({
  role:
    (await prisma.membership.findUnique({ where: { userId_organizationId: { userId, organizationId } } }))
      ?.role ?? null,
  teams: (await prisma.teamUser.findMany({ where: { userId } })).map(({ teamId, role }) => ({
    teamId,
    role,
  })),
  attributes: (await prisma.memberAttributeValue.findMany({ where: { userId } })).map(({ value }) => value),
});

const NO_ACCESS = { role: null, teams: [], attributes: [] };

describe("SSO sign-up from an invite link", () => {
  test.each([
    { role: "owner", teamRole: "admin" },
    { role: "manager", teamRole: "admin" },
    { role: "member", teamRole: "contributor" },
  ] as const)(
    "spends the $role invite, so a removed member cannot rejoin with it",
    async ({ role, teamRole }) => {
      const { admin, organization, team, token } = await seedInvite(role);

      const { userId, landedOn, sessionCookies } = await signUpWithSso(token);

      expect(await prisma.invite.count()).toBe(0);
      expect(await readAccess(userId, organization.id)).toEqual({
        role,
        teams: [{ teamId: team.id, role: teamRole }],
        attributes: ["Berlin"],
      });
      // The invite's page has nothing left to show; the session has to survive the changed redirect.
      expect(landedOn).toBe("/");
      expect(sessionCookies).toHaveLength(1);
      const { can } = await import("@/lib/authorization");
      const actor = { type: "user", id: userId } as const;
      expect(await can(actor, "team.manage", { type: "team", id: team.id })).toBe(teamRole === "admin");

      await removeMember(userId, organization.id, admin.id);

      expect(await acceptInvite(userId, token)).toBe(403);
      expect(await readAccess(userId, organization.id)).toEqual(NO_ACCESS);
    }
  );

  test("spends the invite with DEFAULT_ORGANIZATION_ID set", async () => {
    const { admin, organization, team, token } = await seedInvite("owner");
    instance.defaultOrganizationId = organization.id;

    const { userId, landedOn } = await signUpWithSso(token);

    expect(await prisma.invite.count()).toBe(0);
    expect(landedOn).toBe("/");
    expect(await readAccess(userId, organization.id)).toEqual({
      role: "owner",
      teams: [{ teamId: team.id, role: "admin" }],
      attributes: ["Berlin"],
    });
    await removeMember(userId, organization.id, admin.id);
    expect(await acceptInvite(userId, token)).toBe(403);
  });

  test("spends the invite with SKIP_INVITE_FOR_SSO set, and joins the default team as well", async () => {
    const { admin, organization, team, token } = await seedInvite("manager");
    const defaultTeam = await prisma.team.create({
      data: { name: "Default", organizationId: organization.id },
    });
    instance.skipInvite = true;
    instance.defaultTeamId = defaultTeam.id;

    const { userId } = await signUpWithSso(token);

    expect(await prisma.invite.count()).toBe(0);
    const access = await readAccess(userId, organization.id);
    expect(access.role).toBe("manager");
    expect(access.teams.map(({ teamId }) => teamId).sort()).toEqual([team.id, defaultTeam.id].sort());
    await removeMember(userId, organization.id, admin.id);
    expect(await acceptInvite(userId, token)).toBe(403);
  });

  test("leaves the invite to its page when multi-org is on, where accepting it spends it", async () => {
    const { admin, organization, token } = await seedInvite("owner");
    instance.multiOrg = true;

    const { userId, landedOn } = await signUpWithSso(token);

    expect(landedOn).toBe("/invite");
    expect(await prisma.invite.count()).toBe(1);
    expect(await readAccess(userId, organization.id)).toEqual(NO_ACCESS);
    expect(await acceptInvite(userId, token)).toBe(201);
    expect(await prisma.invite.count()).toBe(0);
    await removeMember(userId, organization.id, admin.id);
    expect(await acceptInvite(userId, token)).toBe(403);
  });
});

describe("provisioning writes for an invite", () => {
  const provision = async (
    seed: Awaited<ReturnType<typeof seedInvite>>,
    overrides: { userId?: string; useDefaultOrganization?: boolean; assignToDefaultTeam?: boolean } = {}
  ) => {
    const userId =
      overrides.userId ??
      (await prisma.user.create({ data: { email: EMAIL, name: "Invitee", emailVerified: true } })).id;
    const { provisionSsoUserMemberships } = await import("@/modules/ee/sso/lib/sso-provisioning");
    const outcome = await provisionSsoUserMemberships({
      userId,
      email: EMAIL,
      provider: "openid",
      organizationId: seed.organization.id,
      assignToDefaultTeam: false,
      signupSource: "invite",
      inviteId: seed.invite.id,
      ...overrides,
    });
    return { userId, outcome };
  };

  const waitForBlockedQuery = () =>
    vi.waitFor(
      async () => {
        const [{ waiting }] = await prisma.$queryRaw<{ waiting: number }[]>`
          SELECT count(*)::int AS "waiting" FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
        `;
        expect(waiting).toBeGreaterThan(0);
      },
      { timeout: 8000, interval: 50 }
    );

  /** Runs `write` in a transaction that commits only once `action` waits for the invite's row lock. */
  const holdInviteLock = async <T>(
    write: (tx: Prisma.TransactionClient) => Promise<unknown>,
    action: () => Promise<T>
  ): Promise<T> => {
    let running: Promise<T> | undefined;
    try {
      await prisma.$transaction(
        async (tx) => {
          await write(tx);
          running = action();
          await waitForBlockedQuery();
        },
        { timeout: 10000 }
      );
    } catch (error) {
      // The rollback released the lock, so the action can finish before the next test starts.
      await running?.catch(() => undefined);
      throw error;
    }
    return running as Promise<T>;
  };

  test("grants nothing when the invite was revoked after the gate read it", async () => {
    const seed = await seedInvite("owner");
    await prisma.invite.delete({ where: { id: seed.invite.id } });

    const { userId, outcome } = await provision(seed);

    expect(outcome).toEqual({ inviteSpent: false });
    expect(await readAccess(userId, seed.organization.id)).toEqual(NO_ACCESS);
  });

  test("grants what the invite says when it is spent, after an administrator lowered it mid-sign-up", async () => {
    const seed = await seedInvite("owner");
    const signUp = await holdInviteLock(
      (tx) => tx.invite.update({ where: { id: seed.invite.id }, data: { role: "member", teamIds: [] } }),
      () => provision(seed)
    );

    expect(signUp.outcome).toEqual({ inviteSpent: true });
    expect(await prisma.invite.count()).toBe(0);
    expect(await readAccess(signUp.userId, seed.organization.id)).toEqual({
      role: "member",
      teams: [],
      attributes: ["Berlin"],
    });
  });

  describe("when the answer to the first commit is lost", () => {
    type TWrites = (tx: Prisma.TransactionClient) => Promise<unknown>;
    const transaction = prisma.$transaction.bind(prisma) as (
      writes: TWrites,
      options?: { timeout: number }
    ) => Promise<unknown>;

    /** Lets `run` settle the first provisioning transaction, then reports a lost connection. */
    const loseFirstAnswer = (run: (writes: TWrites) => Promise<unknown>) => {
      vi.spyOn(prisma, "$transaction").mockImplementationOnce(async (writes: unknown) => {
        await run(writes as TWrites);
        throw new Error("connection lost");
      });
    };
    const rollBack = (writes: TWrites) =>
      expect(
        transaction(async (tx) => {
          await writes(tx);
          throw new Error("rolled back");
        })
      ).rejects.toThrow("rolled back");

    afterEach(() => {
      vi.restoreAllMocks();
    });

    test("keeps what it wrote when it had committed", async () => {
      const seed = await seedInvite("owner");
      loseFirstAnswer((writes) => transaction(writes));

      const { userId, outcome } = await provision(seed);

      expect(outcome).toEqual({ inviteSpent: true });
      expect((await readAccess(userId, seed.organization.id)).role).toBe("owner");
    });

    test("waits for a commit still in progress", async () => {
      const seed = await seedInvite("owner");
      let committing: Promise<unknown> | undefined;
      loseFirstAnswer(
        (writes) =>
          new Promise<void>((written, failed) => {
            committing = transaction(
              async (tx) => {
                await writes(tx);
                written();
                await waitForBlockedQuery();
              },
              { timeout: 10000 }
            );
            committing.catch(failed);
          })
      );

      const { userId, outcome } = await provision(seed);
      await committing;

      expect(outcome).toEqual({ inviteSpent: true });
      expect((await readAccess(userId, seed.organization.id)).role).toBe("owner");
    });

    test("writes again when it had rolled back", async () => {
      const seed = await seedInvite("owner");
      loseFirstAnswer(rollBack);

      const { userId, outcome } = await provision(seed);

      expect(outcome).toEqual({ inviteSpent: true });
      expect(await prisma.invite.count()).toBe(0);
      expect((await readAccess(userId, seed.organization.id)).role).toBe("owner");
    });

    test("keeps the role of another acceptance when the invite was not required", async () => {
      const seed = await seedInvite("owner");
      const defaultTeam = await prisma.team.create({
        data: { name: "Default", organizationId: seed.organization.id },
      });
      instance.skipInvite = true;
      instance.defaultTeamId = defaultTeam.id;
      loseFirstAnswer(async (writes) => {
        await rollBack(writes);
        const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } });
        await prisma.membership.create({
          data: { userId: user.id, organizationId: seed.organization.id, role: "owner", accepted: true },
        });
        await prisma.invite.delete({ where: { id: seed.invite.id } });
      });

      const { userId, outcome } = await provision(seed, { assignToDefaultTeam: true });

      expect(outcome).toEqual({ inviteSpent: false });
      const access = await readAccess(userId, seed.organization.id);
      expect(access.role).toBe("owner");
      expect(access.teams.map(({ teamId }) => teamId)).toEqual([defaultTeam.id]);
    });

    test("does not take another acceptance's membership for its own", async () => {
      const seed = await seedInvite("owner");
      loseFirstAnswer(async (writes) => {
        await rollBack(writes);
        const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAIL } });
        await prisma.membership.create({
          data: { userId: user.id, organizationId: seed.organization.id, role: "member", accepted: true },
        });
        await prisma.invite.delete({ where: { id: seed.invite.id } });
      });

      const { userId, outcome } = await provision(seed);

      expect(outcome).toEqual({ inviteSpent: false });
      expect((await readAccess(userId, seed.organization.id)).role).toBe("member");
    });
  });

  describe("when a member who is already in changes during the sign-up's writes", () => {
    /** A manager whose sign-up still has its writes to do, with no invite left and the default team to join. */
    const seedManager = async () => {
      const seed = await seedInvite("manager");
      await prisma.invite.delete({ where: { id: seed.invite.id } });
      instance.defaultTeamId = seed.team.id;
      const user = await prisma.user.create({ data: { email: EMAIL, name: "Invitee", emailVerified: true } });
      const key = { userId: user.id, organizationId: seed.organization.id };
      await prisma.membership.create({ data: { ...key, role: "manager", accepted: true } });
      return { seed, user, membership: { userId_organizationId: key } };
    };

    test("grants the team what a demotion left them", async () => {
      const { seed, user, membership } = await seedManager();

      await startWhileLocked(
        async (tx) => {
          await lockUserRow(tx, user.id);
          await tx.membership.update({ where: membership, data: { role: "dashboard_viewer" } });
        },
        () => provision(seed, { userId: user.id, assignToDefaultTeam: true })
      );

      expect(await readAccess(user.id, seed.organization.id)).toMatchObject({
        role: "dashboard_viewer",
        teams: [{ teamId: seed.team.id, role: "contributor" }],
      });
    });

    test("leaves no team access without a membership after a removal", async () => {
      const { seed, user, membership } = await seedManager();

      await startWhileLocked(
        async (tx) => {
          await lockUserRow(tx, user.id);
          await tx.membership.delete({ where: membership });
        },
        () => provision(seed, { userId: user.id, assignToDefaultTeam: true })
      );

      // Everyone is admitted here, so the sign-up joins as anyone else does, not with the role removed.
      expect(await readAccess(user.id, seed.organization.id)).toMatchObject({
        role: "member",
        teams: [{ teamId: seed.team.id, role: "contributor" }],
      });
    });
  });

  describe("another acceptance grants a role during the sign-up", () => {
    const seedAcceptance = async () => {
      const seed = await seedInvite("member");
      await prisma.invite.delete({ where: { id: seed.invite.id } });
      instance.defaultTeamId = seed.team.id;
      const user = await prisma.user.create({ data: { email: EMAIL, name: "Invitee", emailVerified: true } });
      const membership = {
        data: {
          userId: user.id,
          organizationId: seed.organization.id,
          role: "manager" as const,
          accepted: true,
        },
      };
      return { seed, user, membership };
    };

    test("keeps it when it commits right before the membership write", async () => {
      const { seed, user, membership } = await seedAcceptance();
      beforeMembershipWrite.run = () => prisma.membership.create(membership);

      await provision(seed, { userId: user.id, assignToDefaultTeam: true });

      expect(await readAccess(user.id, seed.organization.id)).toMatchObject({
        role: "manager",
        teams: [{ teamId: seed.team.id, role: "admin" }],
      });
    });

    test("keeps it when it commits while the membership insert waits on it", async () => {
      const { seed, user, membership } = await seedAcceptance();

      await startWhileLocked(
        (tx) => tx.membership.create(membership),
        () => provision(seed, { userId: user.id, assignToDefaultTeam: true })
      );

      expect(await readAccess(user.id, seed.organization.id)).toMatchObject({
        role: "manager",
        teams: [{ teamId: seed.team.id, role: "admin" }],
      });
    });
  });

  test("falls back to the configured role when the operator admits everyone", async () => {
    const seed = await seedInvite("owner");
    await prisma.invite.update({ where: { id: seed.invite.id }, data: { expiresAt: new Date(0) } });
    instance.defaultOrganizationId = seed.organization.id;

    const { userId, outcome } = await provision(seed, { useDefaultOrganization: true });

    expect(outcome).toEqual({ inviteSpent: false });
    const access = await readAccess(userId, seed.organization.id);
    expect(access.role).not.toBeNull();
    expect(access.role).not.toBe("owner");
    expect(access.teams).toEqual([]);
  });

  test("keeps the invite usable when the membership could not be written", async () => {
    const seed = await seedInvite("owner");

    const { outcome } = await provision(seed, { userId: "no-such-user" });

    expect(outcome).toEqual({ inviteSpent: false });
    expect(await prisma.invite.count()).toBe(1);
  });
});

test("removing a member expires the open invites addressed to them, and nobody else's", async () => {
  const { admin, organization, invite } = await seedInvite("owner");
  const member = await prisma.user.create({ data: { email: EMAIL, name: "Invitee", emailVerified: true } });
  await prisma.membership.create({
    data: { userId: member.id, organizationId: organization.id, role: "member", accepted: true },
  });
  const otherOrganization = await prisma.organization.create({ data: { name: "Other" } });
  const upperCase = await createInvite(organization.id, admin.id, { email: EMAIL.toUpperCase() });
  // `_` is a wildcard in the case-insensitive match unless it is escaped.
  const lookalike = await createInvite(organization.id, admin.id, { email: "inxvitee@example.com" });
  const elsewhere = await createInvite(otherOrganization.id, admin.id);

  await removeMember(member.id, organization.id, admin.id);

  const open = await prisma.invite.findMany({
    where: { expiresAt: { gt: new Date() } },
    select: { id: true },
  });
  expect(open.map(({ id }) => id).sort()).toEqual([lookalike.id, elsewhere.id].sort());
  const { createInviteToken } = await import("@/lib/jwt");
  for (const { id } of [invite, upperCase]) {
    expect(await acceptInvite(member.id, createInviteToken(id, EMAIL, { expiresIn: "7d" }))).toBe(422);
  }
});
