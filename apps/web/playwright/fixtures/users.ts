import bcrypt from "bcryptjs";
import { Page } from "playwright";
import { TestInfo, expect } from "playwright/test";
import { prisma } from "@formbricks/database";
import { Prisma } from "@formbricks/database/prisma";
import { getDefaultAttributeKeys } from "@/modules/ee/contacts/directories/lib/constants";
import { waitForAuthzedProjection } from "@/playwright/utils/authzed";
import { configuredAppUrl } from "@/playwright/utils/sdk-host-page";

export type LoginOptions = {
  /**
   * Open `/` after signing in and land wherever the app sends this user (the survey list, onboarding, a
   * viewer's dashboards). Off by default: most tests navigate to their own page next, and the landing
   * render would be thrown away. A test that needs the workspace id reads `user.workspaceId`, not the URL.
   */
  openApp?: boolean;
};

export const login = async (
  user: Prisma.UserGetPayload<{ include: { memberships: true } }>,
  page: Page,
  { openApp = false }: LoginOptions = {}
) => {
  // The fixture and the spec seed authorization rows through Prisma; let SpiceDB catch up before the
  // first authorized page load, or it redirects to organization setup (ENG-4101).
  await waitForAuthzedProjection(user.id);

  // Better Auth sign-in (replaces the NextAuth csrf + credentials-callback flow; ENG-1054). The
  // fixture's plaintext password is the user name (createUsersFixture hashes `name` into the bcrypt
  // credential account below). Better Auth sets the signed session cookie on the response, which is
  // shared with the browser through Playwright's request/context cookie jar — so the test's next
  // page.goto sends it.
  const response = await page.context().request.post("/api/auth/sign-in/email", {
    data: { email: user.email, password: user.name },
    // As a browser sends it: with any cookie in the jar, Better Auth refuses a sign-in without an Origin.
    headers: { Origin: configuredAppUrl() },
  });
  expect(response.ok(), `Fixture sign-in failed with HTTP ${response.status()}`).toBe(true);

  if (openApp) await page.goto("/");
};

export const createUserFixture = (
  user: Prisma.UserGetPayload<{ include: { memberships: true } }>,
  page: Page,
  ids?: { workspaceId: string }
) => {
  return {
    login: async (options?: LoginOptions) => {
      await login(user, page, options);
    },
    id: user.id,
    organizationId: user.memberships[0]?.organizationId,
    workspaceId: ids?.workspaceId,
  };
};

export type UserFixture = ReturnType<typeof createUserFixture>;

export type UsersFixture = {
  create: (params?: {
    name?: string;
    email?: string;
    organizationName?: string;
    workspaceName?: string;
    withoutWorkspace?: boolean;
    skipSurveySeed?: boolean;
    passwordCost?: number;
  }) => Promise<UserFixture>;
  get: () => UserFixture[];
};

export const createUsersFixture = (page: Page, workerInfo: TestInfo): UsersFixture => {
  const store: { users: UserFixture[] } = {
    users: [],
  };

  return {
    create: async (params?: {
      name?: string;
      email?: string;
      organizationName?: string;
      workspaceName?: string;
      withoutWorkspace?: boolean;
      skipSurveySeed?: boolean;
      // bcrypt cost of the stored password. Defaults to 10 to keep logins cheap; production hashes at 12.
      passwordCost?: number;
    }) => {
      const uname = params?.name ?? `user-${workerInfo.workerIndex}-${Date.now()}`;
      const userEmail = params?.email ?? `${uname}@example.com`;
      const hashedPassword = await bcrypt.hash(uname, params?.passwordCost ?? 10);

      const user = await prisma.user.create({
        data: {
          name: uname,
          email: userEmail,
          password: hashedPassword,
          emailVerified: true,
          locale: "en-US",
          memberships: {
            create: {
              organization: {
                create: {
                  name: params?.organizationName ?? "My Organization",
                  billing: {
                    create: {
                      limits: { workspaces: 3, monthly: { responses: 1500 } },
                      stripeCustomerId: null,
                      usageCycleAnchor: new Date(),
                    },
                  },
                  ...(!params?.withoutWorkspace && {
                    workspaces: {
                      create: {
                        name: params?.workspaceName ?? "My Workspace",
                      },
                    },
                  }),
                },
              },
              role: "owner",
            },
          },
        },
        include: { memberships: true },
      });

      // Better Auth verifies credential sign-in against the `account` table (provider "credential"),
      // not `user.password` — so a Prisma-seeded user needs an explicit credential account for
      // POST /api/auth/sign-in/email (used by `login` above) to succeed (ENG-1054). The bcrypt hash
      // of `uname` is the same secret `login` sends as the plaintext password.
      await prisma.account.create({
        data: {
          userId: user.id,
          type: "credential",
          provider: "credential",
          providerAccountId: user.id,
          password: hashedPassword,
        },
      });

      // Collect workspace ID for tests
      let ids: { workspaceId: string } | undefined;
      if (!params?.withoutWorkspace) {
        const workspace = await prisma.workspace.findFirst({
          where: { organizationId: user.memberships[0].organizationId },
        });

        if (workspace) {
          // A new workspace has no contact directory (ENG-7498). Give it one with the default keys, so
          // the contacts, segments and SDK specs have somewhere to write. The keys keep the workspace as
          // their origin, the shape the directories migration leaves, because specs look them up by it.
          const contactDirectory = await prisma.contactDirectory.create({
            data: { organizationId: workspace.organizationId, name: workspace.name, matchingKey: "email" },
            select: { id: true },
          });
          await prisma.contactAttributeKey.createMany({
            data: getDefaultAttributeKeys().map((key) => ({
              ...key,
              type: "default" as const,
              directoryId: contactDirectory.id,
              workspaceId: workspace.id,
            })),
          });
          await prisma.workspace.update({
            where: { id: workspace.id },
            data: { contactDirectoryId: contactDirectory.id },
          });

          if (!params?.skipSurveySeed) {
            // Not `seedPublishedSurvey`: this draft is in every test's tenant, so it stays unowned (no
            // owner rights for a user whose role a spec narrows) and workspace-visible by column
            // default, which `survey-visibility.spec.ts` relies on as a member's proof of access.
            await prisma.survey.create({
              data: {
                workspaceId: workspace.id,
                createdBy: user.id,
                name: "E2E Seed Survey",
                status: "draft",
                type: "link",
              },
            });
          }

          ids = { workspaceId: workspace.id };
        }
      }

      const userFixture = createUserFixture(user, page, ids);

      store.users.push(userFixture);

      return userFixture;
    },
    get: () => store.users,
  };
};
