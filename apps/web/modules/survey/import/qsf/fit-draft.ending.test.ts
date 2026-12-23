import { prisma } from "@/lib/__mocks__/database";
import { expect, onTestFinished, test, vi } from "vitest";
import { measureDraftBytes } from "../core/fit-draft";
import * as limits from "../limits";
import type { TSurveyImportReport } from "../types";
import {
  blocksElement,
  flowBlock,
  flowElement,
  optionsElement,
  question,
  survey,
} from "./__fixtures__/qsf-builders";
import { loadRecordedPlan, recordedGenerate } from "./__fixtures__/recorded-plans";
import { fitQsfSurveyToCreateLimit } from "./fit-draft";
import { runQsfImport } from "./pipeline";
import { prepareQsfImport } from "./prepare";
import { sanitizeQsfTexts } from "./sanitize-text";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/user/locale", () => ({ getUserLocaleOrDefault: vi.fn(() => Promise.resolve("en-US")) }));
vi.mock("@/lingodotdev/server", () => import("../core/__fixtures__/lingodotdev-server-en-us"));

const prepare = (languages: string[], message?: string) => {
  const qsf = survey(
    "Fit",
    "EN",
    [
      question({
        qid: "QID2",
        type: "TE",
        selector: "SL",
        text: "Feedback?",
        translations: Object.fromEntries(languages.map((code) => [code, { text: "Feedback?" }])),
      }),
      blocksElement([{ id: "BL_1", description: "Block", elements: ["QID2"] }]),
      flowElement([flowBlock("BL_1")]),
      optionsElement({ EOSMessage: message ?? "" }),
    ],
    1
  );
  return prepareQsfImport(qsf, "feedback.qsf");
};

test.each([undefined, "Thanks!"])(
  "reserves room for the default ending with EOSMessage %s",
  async (message) => {
    const { survey: draftSurvey } = prepare(["DE"], message);
    const texts = await sanitizeQsfTexts(draftSurvey, new AbortController().signal);
    expect(draftSurvey.endMessageKey === null).toBe(message === undefined);

    // Both languages would fit in 1,270 bytes if only the file's own message counted.
    const { issues } = fitQsfSurveyToCreateLimit(draftSurvey, texts, 1_270);
    expect(issues).toMatchObject([
      { code: "language_skipped", params: { code: "de-DE", cause: "draft_too_large" } },
    ]);
  }
);

const endingWarnings = (report: TSurveyImportReport) =>
  report.issues
    .filter((issue) => issue.code === "ending_not_translated")
    .map((issue) => issue.params?.languages);

test.each([
  { languages: ["DE"], full: "de-DE", retained: [], warnings: [] },
  {
    languages: ["FR", "DE", "ES"],
    full: "fr-FR, de-DE, es-419",
    retained: ["fr-FR", "de-DE"],
    warnings: ["fr-FR, de-DE"],
  },
])(
  "reports ending stand-ins only for retained languages from $languages",
  async ({ languages, full, retained, warnings }) => {
    vi.mocked(prisma.survey.findMany).mockResolvedValue([]);
    const run = (maxBytes?: number) =>
      runQsfImport({
        prepared: prepare(languages, "Thanks!"),
        workspaceId: "clxx1234567890123456789012",
        organizationId: "org_1",
        userId: null,
        signal: new AbortController().signal,
        deadlineMs: 120_000,
        generate: recordedGenerate(loadRecordedPlan("multilang-en-de.qsf")),
        onProgress: (stage) => {
          // Tighten only the final fit, after the conservative pre-plan estimate has passed.
          if (stage === "assembling" && maxBytes !== undefined) {
            const limit = vi.spyOn(limits, "SURVEY_IMPORT_MAX_DRAFT_BYTES", "get").mockReturnValue(maxBytes);
            onTestFinished(() => limit.mockRestore());
          }
        },
      });
    const uncut = await run();
    expect(endingWarnings(uncut.report)).toEqual([full]);

    const { report } = await run(measureDraftBytes(uncut.payload) - 1);

    expect(report.summary.languages).toEqual(["en-US", ...retained]);
    expect(endingWarnings(report)).toEqual(warnings);
    expect(report.issues).toContainEqual(
      expect.objectContaining({
        code: "language_skipped",
        params: expect.objectContaining({ cause: "draft_too_large" }),
      })
    );
  }
);
