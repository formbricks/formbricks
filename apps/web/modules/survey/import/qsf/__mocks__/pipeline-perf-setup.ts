import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, vi } from "vitest";
import { fitQsfSurveyToCreateLimit } from "../fit-draft";
import type { TQsfSurvey } from "../qsf-model";

/**
 * Other processes can stretch the wall-clock timings in `pipeline-perf.test.ts`. These pass-through
 * spies also track how much work reaches each stage and how often the import yields to the event loop.
 */
const seen = vi.hoisted(() => ({
  yields: 0,
  /** This process's CPU time at the last yield, and the most it spent between two yields. */
  cpuAtLastYield: 0,
  longestStretchMs: 0,
  /** Every raw code handed to the language-code normalizer. */
  languageCodeInputs: [] as string[],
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
vi.mock("node:timers/promises", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:timers/promises")>();
  return {
    ...original,
    setImmediate: (...args: Parameters<typeof original.setImmediate>) => {
      seen.yields += 1;
      const { user, system } = process.cpuUsage();
      seen.longestStretchMs = Math.max(seen.longestStretchMs, (user + system - seen.cpuAtLastYield) / 1000);
      seen.cpuAtLastYield = user + system;
      return original.setImmediate(...args);
    },
  };
});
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
      const texts = await original.sanitizeQsfTexts(...args);
      seen.texts = texts;
      return texts;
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
    assembleQsfDraft: (params: Parameters<typeof original.assembleQsfDraft>[0]) => {
      seen.stages.push({ stage: "assemble", fits: fitsTheBody(params.survey, params.texts) });
      return original.assembleQsfDraft(params);
    },
  };
});

beforeEach(() => {
  vi.mocked(prisma.survey.findMany).mockResolvedValue([]);
  seen.yields = 0;
  seen.languageCodeInputs = [];
  seen.longestPipedScan = 0;
  seen.texts = null;
  seen.stages = [];
});

/**
 * The most CPU time the import spends without giving the event loop back: the longest synchronous
 * stretch, which on the server stalls every other request on the pod for as long. Measured in this
 * process's CPU time between two yields rather than in wall time, so a loaded machine — whose other
 * processes stretch every wall-clock reading — does not move it.
 */
const longestStretchMs = async (work: () => Promise<unknown>): Promise<number> => {
  const start = process.cpuUsage();
  seen.cpuAtLastYield = start.user + start.system;
  seen.longestStretchMs = 0;
  await work();
  const end = process.cpuUsage();
  return Math.max(seen.longestStretchMs, (end.user + end.system - seen.cpuAtLastYield) / 1000);
};

export { seen, longestStretchMs };
