import { createId } from "@paralleldrive/cuid2";
import { beforeAll, beforeEach, expect, vi } from "vitest";
import { createSurveyImport } from "@/app/api/internal/surveys/imports/lib/operations";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { type TDashboardsFixture, seedDashboardsFixture, sessionOf } from "@/integration/dashboards-fixture";
import { openSurveyImportUploadInProcess } from "@/modules/survey/import/core/__fixtures__/in-process-upload";
import type { TImportPlanRequest } from "@/modules/survey/import/core/ai-plan";
import { loadDocumentFixture } from "@/modules/survey/import/document/__fixtures__/load-fixture";
import {
  type TRecordedDocumentPlan,
  loadRecordedDocumentPlan,
  recordedDocumentGenerate,
} from "@/modules/survey/import/document/__fixtures__/recorded-plans";
import { streamSurveyImport } from "../operations";

/**
 * Importing an Excel or CSV question list (ENG-6852) or a Word questionnaire (ENG-6853), seam 1, against
 * real PostgreSQL, SpiceDB and Redis: a file's bytes previewed through the import stream and created through the import's create.
 * The AI is faked at the organization's AI boundary with plans recorded for each file; everything after
 * it — the checks that every text is the file's, the assembly, the logic, the create's own checks, the
 * naming — runs for real.
 */

const ai = vi.hoisted(() => ({
  generate: undefined as undefined | ((request: TImportPlanRequest) => Promise<unknown>),
  calls: 0,
}));

// Vitest cannot start the app's worker, so the upload is read in this thread, across the same
// boundary (`core/upload-thread.test.ts` runs the real thread).
vi.mock("@/modules/survey/import/core/upload-thread", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/survey/import/core/upload-thread")>()),
  openSurveyImportUpload: (
    bytes: Uint8Array,
    options?: import("@/modules/survey/import/core/upload-thread").TOpenSurveyImportUploadOptions
  ) => openSurveyImportUploadInProcess(bytes, options),
}));
vi.mock("@/lib/ai/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ai/service")>()),
  assertOrganizationAIConfigured: () => Promise.resolve({}),
  generateOrganizationAIObject: async (request: TImportPlanRequest) => {
    ai.calls += 1;
    if (!ai.generate) throw new Error("No recorded plan for this call");
    return ai.generate(request);
  },
}));

// i18next-icu's ESM build cannot construct IntlMessageFormat under Node's own module loader, so outside
// Next's bundler `t` returns messages uninterpolated. Names are checked with the en-US strings.
vi.mock("@/lingodotdev/server", async () => {
  const { default: enUS } = await import("@/locales/en-US.json");
  const lookup = (key: string): unknown =>
    key
      .split(".")
      .reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], enUS);
  /** The en-US message under `key`, or the key itself when there is none. */
  const messageAt = (key: string): string => {
    const message = lookup(key);
    return typeof message === "string" ? message : key;
  };
  return {
    getTranslate: () =>
      Promise.resolve((key: string, options: Record<string, unknown> = {}) =>
        messageAt(key).replaceAll(/\{(\w+)\}/g, (match, name: string) =>
          name in options ? String(options[name]) : match
        )
      ),
  };
});

export let fixture: TDashboardsFixture;

const owner = () => sessionOf(fixture.users.owner);

export const readEvents = async (response: Response) =>
  (await response.text())
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);

export type TDraft = {
  name: string;
  defaultLanguage: string;
  languages: { code: string; enabled: boolean }[];
  welcomeCard?: { headline: Record<string, string>; subheader?: Record<string, string> };
  blocks: {
    id: string;
    name: string;
    elements: Record<string, unknown>[];
    logic?: { conditions: unknown; actions: { target: string }[] }[];
    logicFallback?: string;
  }[];
  endings: { id: string; headline?: Record<string, string>; subheader?: Record<string, string> }[];
};

type TDone = {
  payload: TDraft & Record<string, unknown>;
  references?: Record<string, unknown>;
  report: {
    source: { kind: string; fileName: string };
    summary: Record<string, unknown>;
    issues: {
      code: string;
      severity: string;
      questionTag?: string;
      place?: Record<string, unknown>;
      questionText?: string;
      params?: Record<string, unknown>;
    }[];
  };
};

/** Preview a file's bytes as the dialog uploads them. */
export const preview = (bytes: Uint8Array, name: string) =>
  streamSurveyImport({
    req: new Request("http://localhost/api/internal/surveys/import/stream", { method: "POST" }),
    authentication: owner(),
    workspaceId: fixture.workspaceId,
    file: new File([new Uint8Array(bytes)], name),
    requestId: "req_preview",
    instance: "/api/internal/surveys/import/stream",
  });

export const previewDone = async (bytes: Uint8Array, name: string): Promise<TDone> => {
  const response = await preview(bytes, name);
  expect(response.status).toBe(200);
  const events = await readEvents(response);
  const done = events.find((event) => event.type === "done");
  if (!done) throw new Error(`The preview did not finish: ${JSON.stringify(events.at(-1))}`);
  return done as unknown as TDone;
};

/** Preview a fixture, the model answering from its recorded plan. */
export const previewFixture = (
  name: string,
  plan: TRecordedDocumentPlan = loadRecordedDocumentPlan(name)
) => {
  ai.generate = recordedDocumentGenerate(plan);
  return previewDone(loadDocumentFixture(name), name);
};

export const commit = (done: TDone, idempotencyKey = createId()) => {
  const { workspaceId: _workspaceId, ...survey } = done.payload;
  return createSurveyImport({
    req: new Request("http://localhost/api/internal/surveys/imports", {
      method: "POST",
      headers: { "Idempotency-Key": `"${idempotencyKey}"` },
    }),
    authentication: owner(),
    // As the dialog sends it: references only when the import returned some.
    body: {
      workspaceId: fixture.workspaceId,
      survey,
      ...(done.references ? { references: done.references } : {}),
    },
    requestId: "req_commit",
    instance: "/api/internal/surveys/imports",
  });
};

beforeAll(async () => {
  fixture = await seedDashboardsFixture();
  await synchronizeAuthzedIntegrationFixture();
});

beforeEach(() => {
  ai.generate = undefined;
  ai.calls = 0;
});

/** The draft's block holding the element with question code `code`, and its position. */
export const blockOf = (draft: TDraft, code: string) => {
  const index = draft.blocks.findIndex((block) => block.elements.some((element) => element.code === code));
  return { index, block: draft.blocks[index] };
};

const elementOf = (draft: TDraft, code: string) =>
  draft.blocks.flatMap((block) => block.elements).find((candidate) => candidate.code === code);

/** The Question ID of the element coded `code`: imports make IDs anew and put file labels in codes. */
export const idOf = (draft: TDraft, code: string) => elementOf(draft, code)?.id;

export const choiceIdsOf = (draft: TDraft, code: string, labels: string[]) => {
  const element = elementOf(draft, code);
  const choices = (element?.choices ?? []) as { id: string; label: Record<string, string> }[];
  return labels.map((label) => choices.find((choice) => choice.label["en-US"] === label)?.id);
};

/** A rule's condition, as `[element, operator, value]`, for a group of one condition. */
export const conditionOf = (rule: { conditions: unknown }) => {
  const group = rule.conditions as {
    conditions: { leftOperand: { value: string }; operator: string; rightOperand?: { value: unknown } }[];
  };
  return group.conditions.map((condition) => [
    condition.leftOperand.value,
    condition.operator,
    condition.rightOperand?.value,
  ]);
};

/** An open question on `ref`'s line, its headline the whole of `cell`. */
export function openTextEntry(ref: string, cell: string) {
  return {
    ref,
    kind: "openText",
    idCell: null,
    sectionCell: null,
    required: false,
    headline: [{ language: "en-US", cell, text: null }],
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
  };
}

export { ai };
