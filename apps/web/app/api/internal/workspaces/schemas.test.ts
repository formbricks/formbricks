import { describe, expect, test } from "vitest";
import { ZWorkspaceUpdateInput } from "@formbricks/types/workspace";
import { STYLE_DEFAULTS } from "@/lib/styling/constants";
import {
  WORKSPACE_DEFAULT_LANGUAGE_MAX_LENGTH,
  WORKSPACE_DELETION_CONFIRMATION_MAX,
  WORKSPACE_HEAD_SCRIPTS_MAX_LENGTH,
  WORKSPACE_NAME_MAX,
  WORKSPACE_RECONTACT_DAYS_MAX,
  ZWorkspaceDeletionBody,
  ZWorkspaceIdParams,
  ZWorkspacePatchBody,
} from "./schemas";

const parse = (body: unknown) => ZWorkspacePatchBody.safeParse(body);

describe("ZWorkspacePatchBody", () => {
  test("accepts a default survey language the survey runtime ships strings for", () => {
    expect(parse({ config: { defaultSurveyLanguage: "de-DE" } }).success).toBe(true);
    // Runtime-only languages are valid here even though the dashboard has no translation for them.
    expect(parse({ config: { defaultSurveyLanguage: "it-IT" } }).success).toBe(true);
  });

  test("accepts clearing the default survey language", () => {
    expect(parse({ config: { defaultSurveyLanguage: null } }).success).toBe(true);
    expect(parse({ config: {} }).success).toBe(true);
  });

  test("accepts a regional variant the runtime serves from its language's bundle", () => {
    for (const defaultSurveyLanguage of ["pt-PT", "de-AT", "es-MX", "en-GB"]) {
      expect(parse({ config: { defaultSurveyLanguage } }).success, defaultSurveyLanguage).toBe(true);
    }
  });

  test("rejects a default survey language the survey runtime ships no strings for", () => {
    // Only in the 215-entry workspace-language catalog, with no survey bundle behind them.
    for (const defaultSurveyLanguage of ["fa-IR", "aa-ET", "nonsense"]) {
      const result = parse({ config: { defaultSurveyLanguage } });
      expect(result.success, defaultSurveyLanguage).toBe(false);
      expect(result.error?.issues[0].path).toEqual(["config", "defaultSurveyLanguage"]);
    }
  });

  test("trims the name and refuses a blank one", () => {
    expect(parse({ name: "  Renamed " }).data).toEqual({ name: "Renamed" });
    expect(parse({ name: "  " }).success).toBe(false);
  });

  // ADR-0065: the theme and logo belong to the Workspace default kit; the kit PATCH bounds them.
  test.each([
    ["styling", { styling: STYLE_DEFAULTS }],
    [
      "logo",
      { logo: { url: "https://example.com/logo.png" }, expectedUpdatedAt: "2026-10-01T10:00:00.000Z" },
    ],
    ["expectedUpdatedAt", { name: "Renamed", expectedUpdatedAt: "2026-10-01T10:00:00.000Z" }],
  ])("rejects %s", (_field, body) => {
    expect(parse(body).success).toBe(false);
  });

  test.each([["config", { config: { defaultSurveyLangauge: "de-DE" } }]])(
    "rejects an unknown key in %s",
    (_where, body) => {
      // The shared schema takes it, stripping the key; only the route's strict copy refuses it.
      expect(ZWorkspaceUpdateInput.safeParse(body).success).toBe(true);
      expect(parse(body).success).toBe(false);
    }
  );

  // `/branding` is the one write path for branding, behind the licence check.
  test.each([["inAppSurveyBranding"], ["linkSurveyBranding"]])("rejects %s", (field) => {
    expect(parse({ [field]: false }).success).toBe(false);
  });
});

describe("ZWorkspacePatchBody input limits", () => {
  const text = (length: number) => "a".repeat(length);
  const refusedAt = (body: unknown) => parse(body).error?.issues.map((issue) => issue.path.join("."));

  test.each([
    ["customHeadScripts", WORKSPACE_HEAD_SCRIPTS_MAX_LENGTH, (n: number) => ({ customHeadScripts: text(n) })],
  ])("takes %s at %i characters and refuses one more", (field, max, build) => {
    expect(refusedAt(build(max))?.filter((path) => path === field) ?? []).toEqual([]);
    expect(refusedAt(build(max + 1))).toContain(field);
  });

  test("caps the default survey language before the runtime-language check reads it", () => {
    const issues = (length: number) =>
      parse({ config: { defaultSurveyLanguage: text(length) } }).error?.issues.map((issue) => issue.message);
    // At the cap only the language check refuses it; one past, the cap does.
    expect(issues(WORKSPACE_DEFAULT_LANGUAGE_MAX_LENGTH)).toEqual(["Unsupported default survey language"]);
    expect(issues(WORKSPACE_DEFAULT_LANGUAGE_MAX_LENGTH + 1)).toContain(
      `Too big: expected string to have <=${WORKSPACE_DEFAULT_LANGUAGE_MAX_LENGTH} characters`
    );
  });

  test("takes back a name longer than today's cap, which older workspaces may have, and bounds it", () => {
    expect(ZWorkspaceDeletionBody.safeParse({ confirmationName: text(WORKSPACE_NAME_MAX + 1) }).success).toBe(
      true
    );
    expect(
      ZWorkspaceDeletionBody.safeParse({ confirmationName: text(WORKSPACE_DELETION_CONFIRMATION_MAX + 1) })
        .error?.issues[0].path
    ).toEqual(["confirmationName"]);
  });

  test.each([["recontactDays", 0, WORKSPACE_RECONTACT_DAYS_MAX, (n: number) => ({ recontactDays: n })]])(
    "takes %s from %i to %i and refuses either side",
    (field, min, max, build) => {
      expect(parse(build(min)).success).toBe(true);
      expect(parse(build(max)).success).toBe(true);
      expect(refusedAt(build(min - 1))).toEqual([field]);
      expect(refusedAt(build(max + 1))).toEqual([field]);
    }
  );

  test("refuses a fractional cooldown", () => {
    expect(refusedAt({ recontactDays: 1.5 })).toEqual(["recontactDays"]);
  });
});

describe("ZWorkspaceIdParams", () => {
  test("rejects an unknown path parameter", () => {
    const workspaceId = "clwork1111111111111111111";
    expect(ZWorkspaceIdParams.safeParse({ workspaceId }).success).toBe(true);
    expect(ZWorkspaceIdParams.safeParse({ workspaceId, extra: "x" }).success).toBe(false);
  });
});
