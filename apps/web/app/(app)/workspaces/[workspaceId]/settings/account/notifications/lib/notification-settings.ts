import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { AuthorizationError } from "@formbricks/types/errors";
import type { TUserNotificationSettings } from "@formbricks/types/user";
import { isSurveyVisibilityReady } from "@/lib/authzed/scope-readiness";
import { buildVisibleSurveyWhereAcrossOrganizations } from "@/lib/survey/visibility/predicate";
import { lockUserNotificationSettings } from "@/lib/user/notification-settings";
import { getUser, updateUser } from "@/lib/user/service";
import type { Membership } from "../types";

/**
 * The notification settings read model, shared by the notifications page (server render + hydration) and
 * `/api/internal/users/me/notification-settings`, so both show the same thing.
 *
 * "Complete" settings carry a value for every survey the user may get alerts for: stored values, legacy
 * values from before the `alert` key existed, and `false` for the rest. A toggle is applied to the complete
 * settings and stored whole, exactly as the page used to submit them.
 */

export const completeNotificationSettings = (
  notificationSettings: Partial<TUserNotificationSettings>,
  memberships: Membership[]
): TUserNotificationSettings => {
  const newNotificationSettings: TUserNotificationSettings = {
    alert: {},
    unsubscribedOrganizationIds: notificationSettings.unsubscribedOrganizationIds ?? [],
  };
  for (const membership of memberships) {
    for (const workspace of membership.organization.workspaces) {
      // set default values for alerts
      for (const survey of workspace.surveys) {
        newNotificationSettings.alert[survey.id] =
          (notificationSettings as unknown as Record<string, Record<string, boolean>>)[survey.id]
            ?.responseFinished ||
          (notificationSettings.alert?.[survey.id] ?? false); // Older rows may have no alert map.
      }
    }
  }
  return newNotificationSettings;
};

const getNotificationMemberships = async (
  userId: string,
  visibilityReady: boolean,
  tx: Prisma.TransactionClient = prisma
): Promise<Membership[]> => {
  // ENG-3282: alerts are only offered for surveys whose responses this user may read.
  const visibleSurveyWhere = buildVisibleSurveyWhereAcrossOrganizations(true, userId, !visibilityReady);
  const memberships = await tx.membership.findMany({
    where: {
      userId,
      // Neither role reads responses: billing sees billing only, and a Dashboard viewer only dashboards
      // (ADR-0025), so neither is offered response alerts.
      role: {
        notIn: ["billing", "dashboard_viewer"],
      },
      OR: [
        {
          // Fetch all workspaces if user role is owner or manager
          role: {
            in: ["owner", "manager"],
          },
        },
        {
          // Filter workspaces based on team membership if user is not owner or manager
          organization: {
            workspaces: {
              some: {
                workspaceTeams: {
                  some: {
                    team: {
                      teamUsers: {
                        some: {
                          userId,
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      ],
    },
    select: {
      organization: {
        select: {
          id: true,
          name: true,
          workspaces: {
            // Apply conditional filtering based on user's role
            where: {
              OR: [
                {
                  // Fetch all workspaces if user is owner or manager
                  organization: {
                    memberships: {
                      some: {
                        userId,
                        role: {
                          in: ["owner", "manager"],
                        },
                      },
                    },
                  },
                },
                {
                  // Only include workspaces accessible through teams if user is not owner or manager
                  workspaceTeams: {
                    some: {
                      team: {
                        teamUsers: {
                          some: {
                            userId,
                          },
                        },
                      },
                    },
                  },
                },
              ],
            },
            select: {
              id: true,
              name: true,
              surveys: {
                where: visibleSurveyWhere,
                select: {
                  id: true,
                  name: true,
                },
              },
            },
          },
        },
      },
    },
  });
  return memberships;
};

export type TNotificationToggle =
  | { type: "alert"; surveyId: string; enabled: boolean }
  | { type: "organizationEmails"; organizationId: string; subscribed: boolean };

/** One switch flipped. Pure: the caller stores the result. */
export const applyNotificationToggle = (
  settings: TUserNotificationSettings,
  toggle: TNotificationToggle
): TUserNotificationSettings => {
  if (toggle.type === "alert") {
    return { ...settings, alert: { ...settings.alert, [toggle.surveyId]: toggle.enabled } };
  }
  const unsubscribed = new Set(settings.unsubscribedOrganizationIds ?? []);
  if (toggle.subscribed) unsubscribed.delete(toggle.organizationId);
  else unsubscribed.add(toggle.organizationId);
  return { ...settings, unsubscribedOrganizationIds: [...unsubscribed] };
};

export type TNotificationSettingsView = {
  settings: TUserNotificationSettings;
  memberships: Membership[];
};

/** The user's complete settings and the organizations, workspaces and surveys they apply to. */
export const getNotificationSettingsView = async (
  userId: string
): Promise<TNotificationSettingsView | null> => {
  const [user, memberships] = await Promise.all([
    getUser(userId),
    isSurveyVisibilityReady().then((ready) => getNotificationMemberships(userId, ready)),
  ]);
  return (
    user && { settings: completeNotificationSettings(user.notificationSettings, memberships), memberships }
  );
};

/** Two email links can open in separate tabs. Read both the audit snapshot and the current switches
 * under the same user lock as automatic subscriptions, so one opt-out cannot undo the other. */
export const updateNotificationSetting = async (
  userId: string,
  toggle: TNotificationToggle
): Promise<{ before: Partial<TUserNotificationSettings>; after: TUserNotificationSettings } | null> => {
  const visibilityReady = await isSurveyVisibilityReady();
  return prisma.$transaction(async (tx) => {
    const user = await lockUserNotificationSettings(tx, userId);
    if (!user) return null;
    const before = user.notificationSettings ?? {};

    const memberships = await getNotificationMemberships(userId, visibilityReady, tx);
    const settings = completeNotificationSettings(before, memberships);
    const available =
      toggle.type === "alert"
        ? Object.hasOwn(settings.alert, toggle.surveyId)
        : memberships.some(({ organization }) => organization.id === toggle.organizationId);
    if (!available) throw new AuthorizationError("Notification setting unavailable");

    const after = applyNotificationToggle(settings, toggle);
    await updateUser(userId, { notificationSettings: after }, tx);
    return { before, after };
  });
};
