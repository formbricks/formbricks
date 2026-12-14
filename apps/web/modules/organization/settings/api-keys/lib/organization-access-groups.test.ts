import { describe, expect, test } from "vitest";
import { OrganizationAccess, OrganizationAccessType } from "@formbricks/types/api-key";
import {
  NO_ORGANIZATION_ACCESS,
  ORGANIZATION_ACCESS_GROUPS,
  canOfferOrganizationAccessWrite,
  getOrganizationAccessFlags,
  hasOrganizationAccess,
  setOrganizationAccessFlag,
} from "./organization-access-groups";

const legacyKeyAccess = { accessControl: { read: true, write: false } };

describe("organization access groups", () => {
  test("offers Access control, then Contact directories, then Knowledge Graphs", () => {
    expect(ORGANIZATION_ACCESS_GROUPS).toEqual(["accessControl", "contactDirectories", "knowledgeGraphs"]);
  });

  test("a new key starts with no organization access", () => {
    expect(hasOrganizationAccess(NO_ORGANIZATION_ACCESS)).toBe(false);
  });

  test("a key minted before Contact directories existed has no Contact directories access", () => {
    expect(getOrganizationAccessFlags(legacyKeyAccess, OrganizationAccess.ContactDirectories)).toEqual({
      read: false,
      write: false,
    });
  });

  test("a key minted before Knowledge Graphs existed has no Knowledge Graphs access", () => {
    expect(getOrganizationAccessFlags(legacyKeyAccess, OrganizationAccess.KnowledgeGraphs)).toEqual({
      read: false,
      write: false,
    });
  });

  test("setting one flag leaves the other group alone", () => {
    const next = setOrganizationAccessFlag(
      legacyKeyAccess,
      OrganizationAccess.ContactDirectories,
      OrganizationAccessType.Write,
      true
    );

    expect(next).toEqual({
      accessControl: { read: true, write: false },
      contactDirectories: { read: false, write: true },
    });
  });

  test("any flag of any group counts as organization access", () => {
    expect(
      hasOrganizationAccess(
        setOrganizationAccessFlag(
          NO_ORGANIZATION_ACCESS,
          OrganizationAccess.ContactDirectories,
          OrganizationAccessType.Read,
          true
        )
      )
    ).toBe(true);
  });

  test.each([
    [OrganizationAccess.AccessControl, true, true],
    [OrganizationAccess.AccessControl, false, false],
    [OrganizationAccess.ContactDirectories, true, true],
    [OrganizationAccess.ContactDirectories, false, true],
  ] as const)("offers %s Write when the floor is cleared=%s: %s", (group, cleared, offered) => {
    expect(canOfferOrganizationAccessWrite(group, cleared)).toBe(offered);
  });
});
