import { describe, expect, test } from "vitest";
import type { TSurveyActorContext } from "./actor-context";
import { getEffectiveVisibility } from "./policy";
import {
  andVisibleSurveys,
  buildHiddenSurveyWhere,
  buildManageableSurveyWhere,
  buildVisibleResponseWhere,
  buildVisibleSurveyWhere,
  buildVisibleSurveyWhereAcrossOrganizations,
  buildWritableSurveyWhere,
  isSurveyHiddenFromMember,
  visibleSurveySqlPredicate,
} from "./predicate";

const member: TSurveyActorContext = {
  enforced: true,
  isOrganizationAdmin: false,
  kind: "user",
  userId: "u-1",
};
const admin: TSurveyActorContext = { enforced: true, isOrganizationAdmin: true, kind: "user", userId: "u-2" };
const apiKey: TSurveyActorContext = { enforced: true, kind: "apiKey" };

const sqlOf = (ctx: TSurveyActorContext) => {
  const fragment = visibleSurveySqlPredicate(ctx, "s");
  return { text: fragment.sql, values: fragment.values };
};

const settledWorkspaceVisible = {
  visibility: "workspace",
  OR: [{ visibilityPending: false }, { visibilityVersion: 0, visibilityProjectedVersion: { lt: 0 } }],
};

/** The surveys `userId` reads as a collaborator: by name, or through a team they are on. */
const readsAsCollaborator = (userId: string) => ({
  visibilityPending: false,
  OR: [
    { userCollaborators: { some: { userId } } },
    { teamCollaborators: { some: { workspaceTeam: { team: { teamUsers: { some: { userId } } } } } } },
  ],
});

describe("buildVisibleSurveyWhere", () => {
  test.each([
    ["an unenforced member", { ...member, enforced: false }],
    ["an unenforced API key", { ...apiKey, enforced: false }],
    ["an organization administrator", admin],
  ] as const)("restricts nothing for %s", (_label, ctx) => {
    expect(buildVisibleSurveyWhere(ctx)).toEqual({});
    expect(buildVisibleResponseWhere(ctx)).toEqual({});
    expect(sqlOf(ctx)).toEqual({ text: "TRUE", values: [] });
  });

  test("a member sees settled workspace-visible surveys, their own, and the ones they collaborate on", () => {
    const visible = { OR: [settledWorkspaceVisible, { ownerId: "u-1" }, readsAsCollaborator("u-1")] };
    expect(buildVisibleSurveyWhere(member)).toEqual(visible);
    expect(buildVisibleResponseWhere(member)).toEqual({ survey: visible });

    const { text, values } = sqlOf(member);
    expect(text).toContain('"s"."ownerId" = ?');
    // A collaborator is locked out while a visibility change is pending, unlike the owner.
    expect(text).toContain(
      '("s"."visibilityPending" = false AND (EXISTS (SELECT 1 FROM "SurveyUserCollaborator"'
    );
    expect(text).toContain('FROM "SurveyTeamCollaborator"');
    expect(values).toEqual(["u-1", "u-1", "u-1"]);
  });

  test("an API key sees settled workspace-visible surveys only — never a restricted or pending one", () => {
    expect(buildVisibleSurveyWhere(apiKey)).toEqual({
      visibility: "workspace",
      OR: [{ visibilityPending: false }, { visibilityVersion: 0, visibilityProjectedVersion: { lt: 0 } }],
    });
    expect(sqlOf(apiKey)).toEqual({
      text: '("s"."visibility" = \'workspace\' AND ("s"."visibilityPending" = false OR ("s"."visibilityVersion" = 0 AND "s"."visibilityProjectedVersion" < 0)))',
      values: [],
    });
  });

  test("refuses an alias that is not a bare identifier", () => {
    expect(() => visibleSurveySqlPredicate(member, 's"; DROP TABLE "Survey')).toThrow("Invalid SQL alias");
  });
});

describe("buildWritableSurveyWhere and buildManageableSurveyWhere", () => {
  test.each([
    ["write", buildWritableSurveyWhere, ["readWrite", "manage"]],
    ["manage", buildManageableSurveyWhere, ["manage"]],
  ] as const)(
    "%s needs Write on the survey, and a team's own workspace access caps its members (ADR-0113)",
    (_level, build, grants) => {
      expect(build(member)).toEqual({
        OR: [
          settledWorkspaceVisible,
          { ownerId: "u-1" },
          {
            visibilityPending: false,
            OR: [
              { userCollaborators: { some: { permission: "write", userId: "u-1" } } },
              {
                teamCollaborators: {
                  some: {
                    permission: "write",
                    workspaceTeam: {
                      permission: { in: [...grants] },
                      team: { teamUsers: { some: { userId: "u-1" } } },
                    },
                  },
                },
              },
            ],
          },
        ],
      });
      expect(build(admin)).toEqual({});
      expect(build(apiKey)).toEqual(buildVisibleSurveyWhere(apiKey));
    }
  );
});

describe("buildVisibleSurveyWhereAcrossOrganizations", () => {
  test("restricts nothing while enforcement is off", () => {
    expect(buildVisibleSurveyWhereAcrossOrganizations(false, "u1")).toEqual({});
  });

  test("admits shared surveys, owned ones, and every survey of an organization the user administers", () => {
    expect(buildVisibleSurveyWhereAcrossOrganizations(true, "u1")).toEqual({
      OR: [
        {
          visibility: "workspace",
          OR: [{ visibilityPending: false }, { visibilityVersion: 0, visibilityProjectedVersion: { lt: 0 } }],
        },
        { ownerId: "u1" },
        readsAsCollaborator("u1"),
        {
          workspace: {
            organization: { memberships: { some: { userId: "u1", role: { in: ["owner", "manager"] } } } },
          },
        },
      ],
    });
  });
});

describe("andVisibleSurveys", () => {
  test("is empty while nothing is restricted, so unenforced queries are unchanged", () => {
    expect(andVisibleSurveys({})).toEqual({});
  });

  test("nests the clause under AND, so it cannot replace the caller's tenant scope", () => {
    const clause = { workspaceId: "other", visibility: "workspace" as const };
    expect({ workspaceId: "mine", ...andVisibleSurveys(clause) }).toEqual({
      workspaceId: "mine",
      AND: [clause],
    });
  });
});

describe("buildHiddenSurveyWhere", () => {
  type TRow = Readonly<{
    /** The user collaborators, and the members of the collaborating teams. */
    namedCollaborators: string[];
    teamCollaborators: string[];
    ownerId: string | null;
    visibility: "workspace" | "restricted";
    visibilityPending: boolean;
    visibilityProjectedVersion: number;
    visibilityVersion: number;
  }>;

  /** Evaluates the clause shapes the predicate emits, with SQL's null semantics for `not`. */
  const matches = (where: Record<string, unknown>, row: TRow): boolean =>
    Object.entries(where).every(([key, condition]) => {
      if (key === "AND") return (condition as Record<string, unknown>[]).every((c) => matches(c, row));
      if (key === "OR") return (condition as Record<string, unknown>[]).some((c) => matches(c, row));
      if (key === "NOT") return !matches(condition as Record<string, unknown>, row);
      if (key === "userCollaborators") {
        return row.namedCollaborators.includes((condition as { some: { userId: string } }).some.userId);
      }
      if (key === "teamCollaborators") {
        const { some } = condition as {
          some: { workspaceTeam: { team: { teamUsers: { some: { userId: string } } } } };
        };
        return row.teamCollaborators.includes(some.workspaceTeam.team.teamUsers.some.userId);
      }
      const value = row[key as keyof TRow];
      if (condition !== null && typeof condition === "object") {
        const operator = condition as { lt?: number; not?: unknown };
        if ("lt" in operator) return typeof value === "number" && value < (operator.lt ?? 0);
        if ("not" in operator) return value !== null && value !== operator.not;
      }
      return value === condition;
    });

  const rows: TRow[] = [];
  for (const visibility of ["workspace", "restricted"] as const) {
    for (const ownerId of [null, "u-1", "u-other"]) {
      for (const [visibilityVersion, visibilityProjectedVersion] of [
        [0, 0],
        [0, -1],
        [1, 0],
        [2, 2],
      ]) {
        for (const [namedCollaborators, teamCollaborators] of [
          [[], []],
          [["u-other"], ["u-other"]],
          [["u-1"], []],
          [[], ["u-1"]],
        ]) {
          rows.push({
            namedCollaborators,
            teamCollaborators,
            ownerId,
            visibility,
            visibilityPending: visibilityVersion !== visibilityProjectedVersion,
            visibilityProjectedVersion,
            visibilityVersion,
          });
        }
      }
    }
  }

  test.each([
    ["an unenforced member", { ...member, enforced: false }],
    ["an unenforced API key", { ...apiKey, enforced: false }],
    ["an organization administrator", admin],
  ] as const)("hides nothing for %s", (_label, ctx) => {
    expect(buildHiddenSurveyWhere(ctx)).toBeNull();
  });

  // The point of the helper: exactly the rows the visible predicate drops, an ownerless restricted
  // survey included, where `NOT visible` would evaluate to null and keep it.
  test.each([
    ["a member", member],
    ["an API key", apiKey],
  ] as const)("is the exact complement of the visible predicate for %s", (_label, ctx) => {
    const hidden = buildHiddenSurveyWhere(ctx);
    expect(hidden).not.toBeNull();

    for (const row of rows) {
      const collaborates =
        ctx.kind === "user" &&
        !row.visibilityPending &&
        [...row.namedCollaborators, ...row.teamCollaborators].includes(ctx.userId);
      const visible =
        getEffectiveVisibility(row) === "workspace" ||
        (ctx.kind === "user" && row.ownerId === ctx.userId) ||
        collaborates;
      expect(matches(hidden ?? {}, row)).toBe(!visible);
      expect(matches(buildVisibleSurveyWhere(ctx), row)).toBe(visible);
    }
  });
});

describe("isSurveyHiddenFromMember", () => {
  const restricted = {
    role: "member",
    userId: "u-1",
    ownerId: "u-9",
    effectivelyRestricted: true,
    isCollaborator: false,
  } as const;

  test("hides an effectively restricted survey from a plain member who doesn't own it", () => {
    expect(isSurveyHiddenFromMember(restricted)).toBe(true);
    expect(isSurveyHiddenFromMember({ ...restricted, ownerId: null })).toBe(true);
  });

  test("fails closed: hides it from any role but owner and manager, billing included", () => {
    expect(isSurveyHiddenFromMember({ ...restricted, role: "billing" })).toBe(true);
    // A role added to the enum later is hidden until this rule says otherwise.
    expect(isSurveyHiddenFromMember({ ...restricted, role: "auditor" as never })).toBe(true);
  });

  test("never from its owner, a collaborator, or the organization's owners and managers", () => {
    expect(isSurveyHiddenFromMember({ ...restricted, isCollaborator: true })).toBe(false);
    expect(isSurveyHiddenFromMember({ ...restricted, ownerId: "u-1" })).toBe(false);
    expect(isSurveyHiddenFromMember({ ...restricted, role: "owner" })).toBe(false);
    expect(isSurveyHiddenFromMember({ ...restricted, role: "manager", ownerId: null })).toBe(false);
  });

  test("hides nothing that is workspace-visible, or while visibility isn't enforced", () => {
    expect(isSurveyHiddenFromMember({ ...restricted, effectivelyRestricted: false })).toBe(false);
  });
});
