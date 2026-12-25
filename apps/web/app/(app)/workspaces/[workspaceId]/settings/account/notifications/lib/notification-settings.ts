import "server-only";
import { prisma } from "@formbricks/database";
import type { Prisma } from "@formbricks/database/prisma";
import { AuthorizationError } from "@formbricks/types/errors";
import type { TOrganizationRole } from "@formbricks/types/memberships";
import { isStoredFlagEnabled } from "@formbricks/types/stored-flag";
import type { TUserNotificationSettings } from "@formbricks/types/user";
import { isSurveyVisibilityReady } from "@/lib/authzed/scope-readiness";
import { buildVisibleSurveyWhereAcrossOrganizations } from "@/lib/survey/visibility/predicate";
import { lockUserNotificationSettings } from "@/lib/user/notification-settings";
import { getUser, updateUser } from "@/lib/user/service";
import type { Membership } from "../types";

// A user can have a legacy per-survey responseFinished flag, an alert map, or neither.
// Only a stored boolean true enables an alert. Keep hidden alerts out of the view, not out of storage.
const storedSwitches = (stored: Partial<TUserNotificationSettings>): TUserNotificationSettings => {
  const alert = Object.fromEntries(
    Object.entries(stored.alert ?? {}).map(([id, value]) => [id, isStoredFlagEnabled(value)])
  );
  const ids = stored.unsubscribedOrganizationIds;
  return {
    ...stored,
    alert,
    unsubscribedOrganizationIds: Array.isArray(ids) ? ids.filter((id) => typeof id === "string") : [],
  };
};

// Legacy flags are a read fallback only. Migrating them on a different switch's write could
// start sending mail: the response pipeline reads only the modern alert map.
export const readNotificationSettings = (
  stored: Partial<TUserNotificationSettings>
): TUserNotificationSettings => {
  const { alert, unsubscribedOrganizationIds } = storedSwitches(stored);
  for (const [id, value] of Object.entries(stored)) {
    if (
      !Object.hasOwn(alert, id) &&
      value &&
      typeof value === "object" &&
      "responseFinished" in value &&
      isStoredFlagEnabled(value.responseFinished)
    ) {
      alert[id] = true;
    }
  }
  return { alert, unsubscribedOrganizationIds };
};

/** Every switch in the caller's view has an explicit boolean, including surveys with no stored alert. */
export const completeNotificationSettings = (
  notificationSettings: Partial<TUserNotificationSettings>,
  memberships: Membership[]
): TUserNotificationSettings => {
  const settings = readNotificationSettings(notificationSettings);
  const alert: Record<string, boolean> = {};
  for (const { organization } of memberships) {
    for (const workspace of organization.workspaces) {
      for (const survey of workspace.surveys) {
        alert[survey.id] = settings.alert[survey.id] ?? false;
      }
    }
  }
  return { ...settings, alert };
};

// The settings list and a single email target share the same membership, team and survey gates.
const notificationScope = (userId: string, visibilityReady: boolean) => {
  const admins = { role: { in: ["owner", "manager"] satisfies TOrganizationRole[] } };
  const onTeam = { workspaceTeams: { some: { team: { teamUsers: { some: { userId } } } } } };
  const membership = {
    userId,
    // Neither billing nor dashboard viewers can read responses (ADR-0025).
    role: { notIn: ["billing", "dashboard_viewer"] satisfies TOrganizationRole[] },
    OR: [admins, { organization: { workspaces: { some: onTeam } } }],
  };
  const workspace: Prisma.WorkspaceWhereInput = {
    OR: [{ organization: { memberships: { some: { userId, ...admins } } } }, onTeam],
  };
  const survey = buildVisibleSurveyWhereAcrossOrganizations(true, userId, !visibilityReady);
  return { membership, workspace, survey };
};

const getNotificationMemberships = async (
  userId: string,
  visibilityReady: boolean
): Promise<Membership[]> => {
  const scope = notificationScope(userId, visibilityReady);
  return prisma.membership.findMany({
    where: scope.membership,
    select: {
      organization: {
        select: {
          id: true,
          name: true,
          workspaces: {
            where: scope.workspace,
            select: {
              id: true,
              name: true,
              surveys: { where: scope.survey, select: { id: true, name: true } },
            },
          },
        },
      },
    },
  });
};

export type TNotificationToggle =
  | { type: "alert"; surveyId: string; enabled: boolean }
  | { type: "organizationEmails"; organizationId: string; subscribed: boolean };

/** Resolve just one switch for an email or a write, including when the user has many workspaces. */
export const getNotificationTarget = async (
  userId: string,
  toggle: TNotificationToggle,
  visibilityReady: boolean,
  tx: Prisma.TransactionClient = prisma
) => {
  const scope = notificationScope(userId, visibilityReady);
  if (toggle.type === "organizationEmails") {
    const membership = await tx.membership.findFirst({
      where: { ...scope.membership, organizationId: toggle.organizationId },
      select: { organization: { select: { name: true } } },
    });
    return membership?.organization ?? null;
  }
  return tx.survey.findFirst({
    where: {
      id: toggle.surveyId,
      AND: [scope.survey],
      workspace: { ...scope.workspace, organization: { memberships: { some: scope.membership } } },
    },
    select: { name: true },
  });
};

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
  toggle: TNotificationToggle & { expectedUserId?: string }
): Promise<{
  before: Partial<TUserNotificationSettings>;
  after: TUserNotificationSettings;
  stored: TUserNotificationSettings;
} | null> => {
  const visibilityReady = await isSurveyVisibilityReady();
  const result = await prisma.$transaction(async (tx) => {
    const user = await lockUserNotificationSettings(tx, userId);
    if (!user) return null;
    const before = user.notificationSettings ?? {};

    const target = await getNotificationTarget(userId, toggle, visibilityReady, tx);
    if (!target) throw new AuthorizationError("Notification setting unavailable");

    const stored = applyNotificationToggle(storedSwitches(before), toggle);
    await updateUser(userId, { notificationSettings: stored }, tx);
    return { before, stored };
  });
  if (!result) return null;

  // Email confirmations only need the switch the user confirmed. Never return unrelated stored IDs.
  if (toggle.expectedUserId) {
    const after =
      toggle.type === "alert"
        ? { alert: { [toggle.surveyId]: result.stored.alert[toggle.surveyId] } }
        : {
            alert: {},
            unsubscribedOrganizationIds: result.stored.unsubscribedOrganizationIds?.filter(
              (id) => id === toggle.organizationId
            ),
          };
    return { ...result, after };
  }

  // The desktop PATCH response still carries every visible switch. Keep that list outside the lock.
  const memberships = await getNotificationMemberships(userId, visibilityReady);
  return { ...result, after: completeNotificationSettings(result.stored, memberships) };
};
