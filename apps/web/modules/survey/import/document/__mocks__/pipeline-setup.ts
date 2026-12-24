import { prisma } from "@/lib/__mocks__/database";
import { beforeEach, expect, vi } from "vitest";
import type { TImportPlanGenerate } from "../../core/ai-plan";
import type { TSurveyImportDraft } from "../../core/draft";
import { SurveyImportFailedError } from "../../core/errors";
import { openZipArchive } from "../../core/zip";
import { loadDocumentFixture, loadDocumentFixtureText } from "../__fixtures__/load-fixture";
import {
  type TRecordedDocumentPlan,
  loadRecordedDocumentPlan,
  recordedDocumentGenerate,
} from "../__fixtures__/recorded-plans";
import { type TRunDocumentImportParams, runDocumentImport } from "../pipeline";
import { type TPreparedDocumentImport, prepareDocumentImport } from "../prepare";

const mocks = vi.hoisted(() => ({
  generateOrganizationAIObject: vi.fn(),
  checkImportDraft: vi.fn<typeof import("../../core/final-gate").checkImportDraft>(),
  realCheckImportDraft: undefined as unknown as typeof import("../../core/final-gate").checkImportDraft,
}));

vi.mock("server-only", () => ({}));
// Only the AI call and the database the naming reads are replaced; the readers, checks, assembly and
// the create's own checks run for real.
vi.mock("@/lib/ai/service", () => ({ generateOrganizationAIObject: mocks.generateOrganizationAIObject }));
vi.mock("@/lib/user/locale", () => ({ getUserLocaleOrDefault: vi.fn(() => Promise.resolve("en-US")) }));
vi.mock("@/lingodotdev/server", () => import("../../core/__fixtures__/lingodotdev-server-en-us"));
vi.mock("../../core/final-gate", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../core/final-gate")>();
  mocks.realCheckImportDraft = original.checkImportDraft;
  return {
    ...original,
    // The pipeline's own way in, through a mock that runs the real check unless a test says otherwise.
    checkImportDraftInSlices: (document: Parameters<typeof original.checkImportDraft>[0]) =>
      Promise.resolve(mocks.checkImportDraft(document)),
  };
});

const WORKSPACE_ID = "clxx1234567890123456789012";

/** A fixture read as the upload's thread reads it. */
const prepareFixture = (name: string, bytes = loadDocumentFixture(name)): TPreparedDocumentImport => {
  if (name.endsWith(".csv"))
    return prepareDocumentImport(
      { type: "csv", text: loadDocumentFixtureText(name), encoding: "utf-8" },
      name
    );
  const type = name.endsWith(".docx") ? "docx" : "xlsx";
  return prepareDocumentImport({ type, archive: openZipArchive(bytes) }, name);
};

const run = (
  prepared: TPreparedDocumentImport,
  generate: TImportPlanGenerate | undefined,
  overrides: Partial<TRunDocumentImportParams> = {}
) =>
  runDocumentImport({
    prepared,
    workspaceId: WORKSPACE_ID,
    organizationId: "org_1",
    userId: "user_1",
    signal: new AbortController().signal,
    deadlineMs: 120_000,
    onProgress: vi.fn(),
    generate,
    ...overrides,
  });

const runFixture = (name: string, plan: TRecordedDocumentPlan = loadRecordedDocumentPlan(name)) =>
  run(prepareFixture(name), recordedDocumentGenerate(plan));

const elementsOf = (document: TSurveyImportDraft) =>
  document.blocks.flatMap((block) => block.elements) as unknown as (Record<string, unknown> & {
    id: string;
    type: string;
  })[];

/** An open question on `ref`'s line, its headline the whole of `cell`. */
const openTextEntry = (ref: string, cell: string, language = "en-US") => ({
  ref,
  kind: "openText",
  idCell: null,
  sectionCell: null,
  required: false,
  headline: [{ language, cell, text: null }],
  subheader: [],
  options: [],
  columns: [],
  lowerLabel: [],
  upperLabel: [],
  dropdown: false,
  inputType: "text",
  scale: null,
  range: null,
  format: null,
  rules: [],
  logicNotes: [],
});

const planOf = (
  questions: TRecordedDocumentPlan["questions"],
  fields: Partial<TRecordedDocumentPlan> = {}
): TRecordedDocumentPlan => ({
  defaultLanguage: "en-US",
  languages: ["en-US"],
  titleCell: null,
  questions,
  skipped: [],
  ...fields,
});

/** Every text the draft shows, in every language. */
const draftTexts = (draft: TSurveyImportDraft): string[] => {
  const texts: string[] = [];
  const collect = (value: unknown, key?: string) => {
    if (Array.isArray(value)) value.forEach((item) => collect(item));
    else if (typeof value === "object" && value !== null) {
      if (
        Object.hasOwn(value, draft.defaultLanguage) &&
        ["headline", "subheader", "label", "lowerLabel", "upperLabel"].includes(key ?? "")
      ) {
        for (const text of Object.values(value))
          if (typeof text === "string" && text !== "") texts.push(text);
      } else for (const [childKey, child] of Object.entries(value)) collect(child, childKey);
    }
  };
  collect(draft.blocks);
  collect(draft.welcomeCard);
  return texts;
};

const failureOf = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => null,
    (reason: unknown) => reason
  );
  expect(error).toBeInstanceOf(SurveyImportFailedError);
  return (error as SurveyImportFailedError).reason;
};

beforeEach(() => {
  vi.mocked(prisma.survey.findMany).mockReset();
  vi.mocked(prisma.survey.findMany).mockResolvedValue([]);
  mocks.generateOrganizationAIObject.mockReset();
  mocks.checkImportDraft.mockReset();
  mocks.checkImportDraft.mockImplementation(mocks.realCheckImportDraft);
});

export {
  mocks,
  WORKSPACE_ID,
  prepareFixture,
  run,
  runFixture,
  elementsOf,
  openTextEntry,
  planOf,
  draftTexts,
  failureOf,
};
