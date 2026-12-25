import { describe, expect, test } from "vitest";
import type {
  TSurveyCollaborator,
  TSurveyCollaboratorCandidate,
  TSurveyCollaboratorPermission,
} from "@/modules/survey/visibility/types";
import {
  addCollaborator,
  buildVisibilityChange,
  getCandidateOptions,
  getCollaboratorNames,
  getInitialCollaborators,
  getRefusedCollaborators,
  haveCollaboratorsChanged,
  isCappedCollaborator,
  removeCollaborator,
  setCollaboratorPermission,
} from "./collaborators";

const team = (
  name: string,
  permission: TSurveyCollaboratorPermission = "read",
  workspaceAccess: TSurveyCollaboratorPermission = "write"
): TSurveyCollaborator => ({
  type: "team",
  id: `t-${name}`,
  name,
  memberCount: 3,
  workspaceAccess,
  permission,
});

const person = (
  name: string,
  permission: TSurveyCollaboratorPermission = "read",
  workspaceAccess: TSurveyCollaboratorPermission = "write"
): TSurveyCollaborator => ({
  type: "user",
  id: `u-${name}`,
  name,
  email: `${name}@example.com`,
  workspaceAccess,
  permission,
});

const namesOf = (collaborators: readonly { name: string }[]) => collaborators.map(({ name }) => name);

describe("editing the list", () => {
  test("adds in the order the server lists: teams first, each group by name", () => {
    const list = [team("Mortgages"), person("Dana")];
    expect(namesOf(addCollaborator(list, team("compliance"), "write"))).toEqual([
      "compliance",
      "Mortgages",
      "Dana",
    ]);
    expect(namesOf(addCollaborator(list, person("Ada"), "read"))).toEqual(["Mortgages", "Ada", "Dana"]);
  });

  test("adding someone already listed changes their level instead of listing them twice", () => {
    expect(addCollaborator([person("Dana", "read")], person("Dana"), "write")).toEqual([
      person("Dana", "write"),
    ]);
  });

  test("a team and a person with the same id are two entries", () => {
    const twins = [
      { ...team("A"), id: "same" },
      { ...person("B"), id: "same" },
    ];
    expect(namesOf(removeCollaborator(twins, twins[0]))).toEqual(["B"]);
    expect(setCollaboratorPermission(twins, twins[1], "write").map(({ permission }) => permission)).toEqual([
      "read",
      "write",
    ]);
  });
});

describe("isCappedCollaborator", () => {
  test.each([
    ["write", "read", true],
    ["write", "write", false],
    ["read", "read", false],
    ["read", "write", false],
  ] as const)("%s on a workspace with %s → %s", (permission, workspaceAccess, expected) => {
    expect(isCappedCollaborator(team("A", permission, workspaceAccess))).toBe(expected);
  });
});

describe("haveCollaboratorsChanged", () => {
  const stored = [team("A"), person("B", "write")];

  test.each([
    ["the same list in another order", [stored[1], stored[0]], false],
    ["another level", [team("A", "write"), stored[1]], true],
    ["one more", [...stored, person("C")], true],
    ["one less", [stored[0]], true],
    ["one swapped for another", [stored[0], person("C", "write")], true],
  ])("%s", (_label, edited, expected) => {
    expect(haveCollaboratorsChanged(stored, edited)).toBe(expected);
  });
});

describe("getCandidateOptions", () => {
  const candidate = (entry: TSurveyCollaborator, isSurveyOwner = false): TSurveyCollaboratorCandidate =>
    entry.type === "team" ? entry : { ...entry, isSurveyOwner };

  test("groups teams and people, and marks those listed and the survey's owner", () => {
    const { teams, people } = getCandidateOptions({
      candidates: [
        candidate(team("Lending")),
        candidate(team("Mortgages")),
        candidate(person("Dana"), true),
        // In Mortgages, so they have access already, but not a row of their own.
        candidate(person("Lee")),
        candidate(person("Sam")),
      ],
      collaborators: [team("Mortgages"), person("Sam")],
      picked: null,
    });
    const marks = (options: typeof teams) =>
      options.map((option) => [option.candidate.name, option.hasAccess]);

    expect(marks(teams)).toEqual([
      ["Lending", false],
      ["Mortgages", true],
    ]);
    expect(marks(people)).toEqual([
      ["Dana", true],
      ["Lee", false],
      ["Sam", true],
    ]);
  });

  test("keeps the picked one listed once its search is cleared, and never twice", () => {
    const picked = candidate(person("Zoe"));
    const peopleFor = (candidates: TSurveyCollaboratorCandidate[]) =>
      namesOf(getCandidateOptions({ candidates, collaborators: [], picked }).people.map((o) => o.candidate));

    expect(peopleFor([candidate(person("Ada"))])).toEqual(["Ada", "Zoe"]);
    expect(peopleFor([candidate(person("Ada")), picked])).toEqual(["Ada", "Zoe"]);
  });
});

describe("getInitialCollaborators", () => {
  test("suggested teams start at Write, also one the workspace caps at Read", () => {
    const { permission: _permission, ...suggestion } = team("Compliance", "read", "read");
    expect(getInitialCollaborators([], [suggestion as TSurveyCollaborator])).toEqual([
      team("Compliance", "write", "read"),
    ]);
  });

  test("a stored list wins over suggestions, and nothing is suggested outside activation", () => {
    expect(getInitialCollaborators([team("A")], [team("B")])).toEqual([team("A")]);
    expect(getInitialCollaborators([], undefined)).toEqual([]);
  });
});

describe("buildVisibilityChange", () => {
  const list = [team("A", "write")];
  const sent = [{ type: "team", id: "t-A", permission: "write" }];
  const restricted = { visibility: "restricted", pending: null, collaborators: [] } as const;
  const base = { collaborators: [], isListEdited: true, version: 4, isActivation: false } as const;

  test("another list repeats the stored visibility", () => {
    expect(
      buildVisibilityChange({
        ...base,
        state: { ...restricted, collaborators: [] },
        picked: null,
        collaborators: list,
      })
    ).toEqual({ visibility: "restricted", expectedVersion: 4, collaborators: sent });
  });

  test("another list doesn't call off a workspace grant in flight", () => {
    const state = { ...restricted, collaborators: [], pending: "workspace" as const };
    expect(buildVisibilityChange({ ...base, state, picked: null, collaborators: list }).visibility).toBe(
      "workspace"
    );
  });

  test("activating stores the shown Restricted, so a workspace grant in flight can't land", () => {
    const state = { ...restricted, collaborators: [], pending: "workspace" as const };
    expect(buildVisibilityChange({ ...base, state, picked: null, isActivation: true })).toEqual({
      visibility: "restricted",
      expectedVersion: 4,
    });
  });

  test("an unchanged list is left out", () => {
    expect(
      buildVisibilityChange({
        ...base,
        state: { ...restricted, collaborators: list },
        picked: "workspace",
        collaborators: list,
      })
    ).toEqual({ visibility: "workspace", expectedVersion: 4 });
  });

  test("a list edited while Restricted is saved along with making the survey visible", () => {
    expect(
      buildVisibilityChange({
        ...base,
        state: { ...restricted, collaborators: [] },
        picked: "workspace",
        collaborators: list,
      })
    ).toEqual({ visibility: "workspace", expectedVersion: 4, collaborators: sent });
  });

  test("suggested teams are stored by activating as Restricted, not as visible to the workspace", () => {
    const suggested = {
      ...base,
      state: { ...restricted, collaborators: [] },
      collaborators: list,
      isListEdited: false,
      isActivation: true,
    };
    expect(buildVisibilityChange({ ...suggested, picked: "workspace" })).toEqual({
      visibility: "workspace",
      expectedVersion: 4,
    });
    expect(buildVisibilityChange({ ...suggested, picked: null })).toEqual({
      visibility: "restricted",
      expectedVersion: 4,
      collaborators: sent,
    });
  });

  test("restricting sends the list with it", () => {
    expect(
      buildVisibilityChange({
        ...base,
        state: { visibility: "workspace", pending: null, collaborators: [] },
        picked: "restricted",
        collaborators: list,
      })
    ).toEqual({ visibility: "restricted", expectedVersion: 4, collaborators: sent });
  });
});

describe("getRefusedCollaborators", () => {
  const sent = [team("A"), person("B"), person("C")];

  test("finds the entries the server named", () => {
    const invalid_params = [
      { name: "collaborators.0.id", reason: "no" },
      { name: "collaborators.2.id", reason: "no" },
    ];
    expect(namesOf(getRefusedCollaborators({ invalid_params }, sent))).toEqual(["A", "C"]);
  });

  test.each([
    [undefined],
    [[{ name: "visibility", reason: "no" }]],
    [[{ name: "collaborators.9.id", reason: "no" }]],
  ])("names nobody for %j", (invalid_params) => {
    expect(getRefusedCollaborators({ invalid_params }, sent)).toEqual([]);
  });
});

describe("getCollaboratorNames", () => {
  test.each([
    [[], { names: [], total: 0 }],
    [["A"], { names: ["A"], total: 1 }],
    [["A", "B", "C"], { names: ["A", "B", "C"], total: 3 }],
    [["A", "B", "C", "D"], { names: ["A", "B", "C"], total: 4 }],
  ])("%j", (names, expected) => {
    expect(getCollaboratorNames(names.map((name) => team(name)))).toEqual(expected);
  });
});
