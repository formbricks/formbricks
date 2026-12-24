import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, vi } from "vitest";
import * as createInput from "@/app/api/v3/surveys/create-input";
import { ZV3CreateSurveyImportDraftBody } from "@/app/api/v3/surveys/schemas";
import * as validation from "@/app/api/v3/surveys/validation";
import { jsonBytes } from "../../core/fit-draft";
import { SURVEY_IMPORT_MAX_DRAFT_BYTES } from "../../limits";
import { fitQsfSurveyToCreateLimit } from "../fit-draft";
import type { TQsfSurvey } from "../qsf-model";
import { completedTurns, countYields } from "./count-yields";

/** Work reaching each stage and the event-loop turns it gives back. */
const seen = vi.hoisted(() => ({
  sanitizeYields: 0,
  assemblyYields: 0,
  checks: [] as { fits: boolean; turns: { check: string; turn: number }[] }[],
  /** Every raw code handed to the language-code normalizer. */
  languageCodeInputs: [] as string[],
  pipedScans: 0,
  longestPipedScan: 0,
  /** The last sanitized texts, which the plan and the assembly copy from. */
  texts: null as Parameters<typeof import("../fit-draft").fitQsfSurveyToCreateLimit>[1] | null,
  /** For each `planQsfImport` and `assembleQsfDraft` call: whether its survey already fit the body. */
  stages: [] as { stage: "plan" | "assemble"; fits: boolean }[],
}));

vi.mock("server-only", () => ({}));
// The draft's name is looked up in the workspace and suffixed in the user's language (English here).
vi.mock("@/lib/user/locale", () => ({ getUserLocaleOrDefault: vi.fn(() => Promise.resolve("en-US")) }));
vi.mock("@/lingodotdev/server", () => import("../../core/__fixtures__/lingodotdev-server-en-us"));
vi.mock("@/modules/survey/lib/permission", () => ({
  getExternalUrlsPermission: vi.fn(() => Promise.resolve(true)),
}));
vi.mock("../language-codes", async (importOriginal) => {
  const original = await importOriginal<typeof import("../language-codes")>();
  return {
    ...original,
    normalizeQualtricsLanguageCode: (raw: string) => {
      seen.languageCodeInputs.push(raw);
      return original.normalizeQualtricsLanguageCode(raw);
    },
  };
});
vi.mock("../piped-text", async (importOriginal) => {
  const original = await importOriginal<typeof import("../piped-text")>();
  return {
    ...original,
    collectEmbeddedDataReferences: (text: string) => {
      seen.pipedScans += 1;
      seen.longestPipedScan = Math.max(seen.longestPipedScan, text.length);
      return original.collectEmbeddedDataReferences(text);
    },
  };
});

/** Whether a survey, as a stage gets it, already fits the create's body on the fit's own bound. */
const fitsTheBody = (survey: TQsfSurvey, texts: Parameters<typeof fitQsfSurveyToCreateLimit>[1]): boolean =>
  fitQsfSurveyToCreateLimit(structuredClone(survey), texts).issues.length === 0;

vi.mock("../sanitize-text", async (importOriginal) => {
  const original = await importOriginal<typeof import("../sanitize-text")>();
  return {
    ...original,
    sanitizeQsfTexts: async (...args: Parameters<typeof original.sanitizeQsfTexts>) => {
      const { result, yields } = await countYields(() => original.sanitizeQsfTexts(...args));
      seen.sanitizeYields = yields;
      seen.texts = result;
      return result;
    },
  };
});
vi.mock("../ai-plan", async (importOriginal) => {
  const original = await importOriginal<typeof import("../ai-plan")>();
  return {
    ...original,
    planQsfImport: (params: Parameters<typeof original.planQsfImport>[0]) => {
      seen.stages.push({
        stage: "plan",
        fits: seen.texts !== null && fitsTheBody(params.survey, seen.texts),
      });
      return original.planQsfImport(params);
    },
  };
});
vi.mock("../assemble", async (importOriginal) => {
  const original = await importOriginal<typeof import("../assemble")>();
  return {
    ...original,
    assembleQsfDraft: async (params: Parameters<typeof original.assembleQsfDraft>[0]) => {
      seen.stages.push({ stage: "assemble", fits: fitsTheBody(params.survey, params.texts) });
      const { result, yields } = await countYields(() => original.assembleQsfDraft(params));
      seen.assemblyYields = yields;
      return result;
    },
  };
});
vi.mock("../../core/final-gate", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../core/final-gate")>();
  return {
    ...original,
    checkImportDraftInSlices: async (...args: Parameters<typeof original.checkImportDraftInSlices>) => {
      const fits = jsonBytes(args[0]) <= SURVEY_IMPORT_MAX_DRAFT_BYTES;
      const start = completedTurns();
      const turns: { check: string; turn: number }[] = [];
      const record =
        <Args extends unknown[], Result>(check: string, run: (...args: Args) => Result) =>
        (...params: Args) => {
          turns.push({ check, turn: completedTurns() - start });
          return run(...params);
        };

      const parse = record("schema", ZV3CreateSurveyImportDraftBody.safeParse);
      const validate = record("document", validation.validateV3SurveyDocument);
      const create = record("create-input", createInput.checkV3SurveyCreateInputWithoutWriting);
      const schemaSpy = vi.spyOn(ZV3CreateSurveyImportDraftBody, "safeParse").mockImplementation(parse);
      const documentSpy = vi.spyOn(validation, "validateV3SurveyDocument").mockImplementation(validate);
      const createSpy = vi
        .spyOn(createInput, "checkV3SurveyCreateInputWithoutWriting")
        .mockImplementation(create);
      try {
        const result = await original.checkImportDraftInSlices(...args);
        seen.checks.push({ fits, turns });
        return result;
      } finally {
        schemaSpy.mockRestore();
        documentSpy.mockRestore();
        createSpy.mockRestore();
      }
    },
  };
});

beforeEach(() => {
  vi.mocked(prisma.survey.findMany).mockResolvedValue([]);
  seen.sanitizeYields = 0;
  seen.assemblyYields = 0;
  seen.checks = [];
  seen.languageCodeInputs = [];
  seen.pipedScans = 0;
  seen.longestPipedScan = 0;
  seen.texts = null;
  seen.stages = [];
});

export { seen };
