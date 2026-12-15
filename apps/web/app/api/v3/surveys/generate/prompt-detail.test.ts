import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { isV3SurveyGeneratePromptDetailed } from "./prompt-detail";

const HELPER_PROMPT_KEYS = ["prompt_helper_onboarding", "prompt_helper_churn", "prompt_helper_pmf"] as const;

const localesDir = path.resolve(__dirname, "../../../../../locales");

const helperPromptCases = readdirSync(localesDir)
  .filter((file) => file.endsWith(".json"))
  .flatMap((file) => {
    const messages = JSON.parse(readFileSync(path.join(localesDir, file), "utf8")) as {
      workspace: { surveys: { ai_create: Record<string, string> } };
    };
    const aiCreate = messages.workspace.surveys.ai_create;
    return HELPER_PROMPT_KEYS.map((key) => [path.basename(file, ".json"), key, aiCreate[key]] as const);
  });

describe("isV3SurveyGeneratePromptDetailed", () => {
  test.each([
    ["superhuman PMF", false], // 14 characters, 2 words
    ["why do new users churn", false], // 22 characters, 5 words: too short
    ["onboarding-feedback-survey-for-trial", false], // 36 characters, 1 word: too few words
    ["   why   do   new   users   ", false], // 22 characters once trimmed
    ["create an onboarding survey", true], // 27 characters, 4 words
    ["  create an onboarding survey  ", true],
  ])("%j is detailed: %s", (prompt, expected) => {
    expect(isV3SurveyGeneratePromptDetailed(prompt)).toBe(expected);
  });

  // Chinese and Japanese put no spaces between words, and one character carries what takes a Latin
  // word several letters (ENG-7512).
  test.each([
    ["了解用户为什么取消订阅", true], // zh-Hans: "find out why users cancel their subscription"
    ["了解用戶為什麼取消訂閱", true], // zh-Hant
    ["ユーザーが解約する理由を調べたい", true], // ja: "I want to find out why users cancel"
    ["新しいユーザーのオンボーディング調査を作成", true], // ja: "create an onboarding survey for new users"
    ["用户满意度", false], // zh: "user satisfaction", too short to generate from
    ["顧客満足度", false], // ja: "customer satisfaction"
    ["NPS调查", false], // zh: "NPS survey"
    ["Product-Market-Fit 调查，问卷", false], // 3 words: the full-width comma between them is not a word
    ["𠮷野家𠮷野家𠮷", false], // 7 letters, 2 outside the BMP: weighted length 21, under 24
    ["create，an，onboarding，survey", false], // no CJK letters: full-width commas split nothing, 1 word
    ["衡量 Product-Market-Fit，了解用户的想法", true], // mixed scripts: 1 spaced word + 5 from 9 letters
  ])("%j is detailed: %s", (prompt, expected) => {
    expect(isV3SurveyGeneratePromptDetailed(prompt)).toBe(expected);
  });

  test("covers the helper prompts of every locale", () => {
    expect(helperPromptCases.map(([locale]) => locale)).toEqual(
      expect.arrayContaining(["en-US", "ja-JP", "zh-Hans-CN", "zh-Hant-TW"])
    );
  });

  test.each(helperPromptCases)("the %s helper prompt %s is detailed", (_locale, _key, prompt) => {
    expect(prompt).toBeTypeOf("string");
    expect(isV3SurveyGeneratePromptDetailed(prompt)).toBe(true);
  });
});
