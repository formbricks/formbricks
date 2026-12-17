import {
  OrganizationAccess,
  type TOrganizationAccess,
  type TOrganizationAccessFlags,
} from "@formbricks/types/api-key";

/**
 * The organization-level permissions the API key settings offer, in the order they are shown: Access
 * control (members and teams) and Contact directories (the directories themselves, ADR 0096). Pure, so
 * the add and view dialogs render one rule.
 */
export const ORGANIZATION_ACCESS_GROUPS = [
  OrganizationAccess.AccessControl,
  OrganizationAccess.ContactDirectories,
  OrganizationAccess.KnowledgeGraphs,
] as const;

export type TOrganizationAccessGroup = (typeof ORGANIZATION_ACCESS_GROUPS)[number];

const NO_ACCESS: TOrganizationAccessFlags = { read: false, write: false };

/** What a new key starts with: no organization access at all. */
export const NO_ORGANIZATION_ACCESS: TOrganizationAccess = {
  accessControl: NO_ACCESS,
  contactDirectories: NO_ACCESS,
  knowledgeGraphs: NO_ACCESS,
};

/** One group's flags. A key minted before the group existed has no entry for it: no access. */
export const getOrganizationAccessFlags = (
  access: TOrganizationAccess,
  group: TOrganizationAccessGroup
): TOrganizationAccessFlags => access[group] ?? NO_ACCESS;

/** `access` with one flag of one group changed. */
export const setOrganizationAccessFlag = (
  access: TOrganizationAccess,
  group: TOrganizationAccessGroup,
  flag: keyof TOrganizationAccessFlags,
  value: boolean
): TOrganizationAccess => ({
  ...access,
  [group]: { ...getOrganizationAccessFlags(access, group), [flag]: value },
});

/** Whether the key would hold any organization-level permission. */
export const hasOrganizationAccess = (access: TOrganizationAccess): boolean =>
  ORGANIZATION_ACCESS_GROUPS.some((group) => {
    const flags = getOrganizationAccessFlags(access, group);
    return flags.read || flags.write;
  });

/**
 * Whether the creator may offer a group's Write. Access control write manages the organization's users,
 * so it needs the user-management floor (ENG-3075); Contact directories write is an Owner or Manager
 * decision, the same people who may mint a key at all, so it needs nothing more.
 */
export const canOfferOrganizationAccessWrite = (
  group: TOrganizationAccessGroup,
  canGrantUserManagementAccess: boolean
): boolean => group !== OrganizationAccess.AccessControl || canGrantUserManagementAccess;
