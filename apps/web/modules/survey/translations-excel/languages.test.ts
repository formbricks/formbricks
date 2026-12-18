import { describe, expect, test } from "vitest";
import { SURVEY, columns, readOf, row } from "./__fixtures__/translations-test-data";
import { buildLanguageMappings } from "./languages";
import type { TTranslationsIssue } from "./types";

const read = () =>
  readOf(
    [row("survey > welcomeCard > headline", { de: { raw: "Hallo" }, "ar-SA": { raw: "مرحبا" } })],
    columns([
      { code: "en", isDefault: true, canonical: "en-US" },
      { code: "de", canonical: "de-DE" },
      { code: "ar-SA" },
    ])
  );

describe("buildLanguageMappings", () => {
  test("matches a survey language by its canonical code", () => {
    const survey = structuredClone(SURVEY);
    const german = survey.languages.find(({ default: isDefault }) => !isDefault);
    if (!german) throw new Error("fixture language missing");
    german.language.code = "de-DE";
    const issues: TTranslationsIssue[] = [];

    const { languages } = buildLanguageMappings({
      localSurvey: survey,
      read: read(),
      workspaceLanguages: [],
      canManageWorkspace: false,
      issues,
    });

    expect(languages.find(({ code }) => code === "de")?.status).toBe("existing");
    expect(issues).not.toContainEqual(
      expect.objectContaining({ code: "removed_language", language: "de-DE" })
    );
  });

  test("only promises to create a new language when the workspace can manage languages", () => {
    const asManager = buildLanguageMappings({
      localSurvey: SURVEY,
      read: read(),
      workspaceLanguages: [],
      canManageWorkspace: true,
      issues: [],
    });
    const asMember = buildLanguageMappings({
      localSurvey: SURVEY,
      read: read(),
      workspaceLanguages: [],
      canManageWorkspace: false,
      issues: [],
    });

    expect(asManager.languages.find(({ code }) => code === "ar-SA")?.status).toBe("create-in-workspace");
    expect(asMember.languages.find(({ code }) => code === "ar-SA")?.status).toBe("blocked");
  });
});
