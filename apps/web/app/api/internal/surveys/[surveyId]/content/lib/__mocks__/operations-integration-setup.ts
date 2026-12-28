import { createId } from "@paralleldrive/cuid2";
import { beforeAll, beforeEach, expect, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { exportSurveyOperation } from "@/app/api/internal/surveys/[surveyId]/export/lib/operations";
import { streamSurveyImport } from "@/app/api/internal/surveys/import/lib/operations";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { type TDashboardsFixture, seedDashboardsFixture, sessionOf } from "@/integration/dashboards-fixture";
import { openSurveyImportUploadInProcess } from "@/modules/survey/import/core/__fixtures__/in-process-upload";
import type { TSurveyImportMatch } from "@/modules/survey/import/types";
import { updateSurveyContent } from "../operations";

/**
 * Updating a matched survey from a Formbricks file (ENG-6851), seam 1, against real PostgreSQL, SpiceDB
 * and Redis: a survey is exported, its file edited and previewed back into the same workspace as a
 * Match, and committed through the Update. The stale file, "Update anyway", the active lock and a
 * survey going live while the Update waits are each checked against what is in the database after.
 *
 * The plan's entitlements are the one boundary faked: external URLs are a licence question this
 * harness has no licence for.
 */

const entitlements = vi.hoisted(() => ({ contacts: true, externalUrls: true }));

// Vitest cannot start the app's worker, so the upload is read in this thread, across the same
// boundary (`core/upload-thread.test.ts` runs the real thread).
vi.mock("@/modules/survey/import/core/upload-thread", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/survey/import/core/upload-thread")>()),
  openSurveyImportUpload: (
    bytes: Uint8Array,
    options?: import("@/modules/survey/import/core/upload-thread").TOpenSurveyImportUploadOptions
  ) => openSurveyImportUploadInProcess(bytes, options),
}));
vi.mock("@/modules/ee/license-check/lib/utils", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/license-check/lib/utils")>()),
  getIsContactsEnabled: () => Promise.resolve(entitlements.contacts),
}));
vi.mock("@/modules/survey/lib/permission", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/survey/lib/permission")>()),
  getExternalUrlsPermission: () => Promise.resolve(entitlements.externalUrls),
}));

// The Update's feedback-source reconciliation runs after its commit; a test makes it fail once.
const afterCommit = vi.hoisted(() => ({ fail: false }));
vi.mock("@/lib/feedback-source/mapping-reconciliation", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/feedback-source/mapping-reconciliation")>();
  return {
    ...original,
    scheduleFeedbackSourceReconciliation: async (
      ...args: Parameters<typeof original.scheduleFeedbackSourceReconciliation>
    ) => {
      if (afterCommit.fail) {
        afterCommit.fail = false;
        throw new Error("reconciliation failed");
      }
      return original.scheduleFeedbackSourceReconciliation(...args);
    },
  };
});

// i18next-icu's ESM build cannot construct IntlMessageFormat under Node's own module loader, so outside
// Next's bundler `t` returns messages uninterpolated. Names are checked with the en-US strings,
// interpolated as ICU would.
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
export let checkoutId: string;
export let pricingId: string;

export const owner = () => sessionOf(fixture.users.owner);

const choice = (id: string, label: string) => ({ id, label: { default: label } });

export const BLOCKS: TSurveyBlock[] = [
  {
    id: createId(),
    name: "Block 1",
    elements: [
      {
        id: "color",
        type: TSurveyElementTypeEnum.MultipleChoiceSingle,
        headline: { default: "Which color?" },
        required: true,
        shuffleOption: "none",
        choices: [choice("red", "Red"), choice("blue", "Blue"), choice("green", "Green")],
      },
      {
        id: "feedback",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "Anything else?" },
        required: false,
        inputType: "text",
        charLimit: { enabled: false },
      },
    ],
  },
];

export type TFile = Record<string, unknown> & { survey: Record<string, unknown> };

/** A survey in the fixture's workspace, with what an Update must keep: its name, status and styling. */
export const seedSurvey = async ({
  status,
  type = "link",
  triggerIds = [],
  visibility = "workspace",
}: {
  status: "draft" | "inProgress" | "paused" | "completed";
  type?: "link" | "app";
  triggerIds?: string[];
  visibility?: "workspace" | "restricted";
}) => {
  const survey = await prisma.survey.create({
    data: {
      name: "Onboarding",
      type,
      status,
      visibility,
      workspaceId: fixture.workspaceId,
      ownerId: fixture.users.owner,
      blocks: BLOCKS,
      endings: [{ id: createId(), type: "endScreen", headline: { default: "Thanks!" } }],
      styling: { overwriteThemeStyling: true, brandColor: { light: "#ff0000" } },
      metadata: { title: { default: "Share title" } },
      ...(triggerIds.length > 0
        ? { triggers: { create: triggerIds.map((actionClassId) => ({ actionClassId })) } }
        : {}),
    },
    select: { id: true },
  });
  await synchronizeAuthzedIntegrationFixture();
  return survey.id;
};

/** The survey's Formbricks file, as the card menu downloads it. */
export const exportFile = async (surveyId: string): Promise<TFile> => {
  const response = await exportSurveyOperation({
    surveyId,
    format: "json",
    authentication: owner(),
    requestId: "req_export",
    instance: `/api/internal/surveys/${surveyId}/export`,
  });
  expect(response.status).toBe(200);
  return (await response.json()) as TFile;
};

/** The file with its survey edited, the way a user or an AI assistant edits it. */
export const editFile = (file: TFile, edit: (survey: Record<string, unknown>) => void): TFile => {
  const copy = structuredClone(file);
  edit(copy.survey);
  return copy;
};

export type TPreviewDone = {
  payload: Record<string, unknown>;
  references: Record<string, unknown>;
  report: { issues: { code: string; questionTag?: string; params?: Record<string, unknown> }[] };
  match?: TSurveyImportMatch;
};

/** Preview a file's bytes into the fixture's workspace, as the dialog uploads them. */
export const preview = async (
  file: unknown,
  authentication: TV3Authentication = owner()
): Promise<TPreviewDone> => {
  const response = await streamSurveyImport({
    req: new Request("http://localhost/api/internal/surveys/import/stream", { method: "POST" }),
    authentication,
    workspaceId: fixture.workspaceId,
    file: new File([JSON.stringify(file)], "Onboarding.formbricks.json"),
    requestId: "req_preview",
    instance: "/api/internal/surveys/import/stream",
  });
  expect(response.status).toBe(200);
  const done = (await response.text())
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .find((event) => event.type === "done");
  if (!done) throw new Error("The preview did not finish");
  return done as TPreviewDone;
};

/** Commit a previewed Match as an Update, as the dialog does. */
export const update = (
  surveyId: string,
  done: TPreviewDone,
  { updatedAt, triggers = "file" }: { updatedAt: string; triggers?: "file" | "keep" },
  auditLog?: TV3AuditLog
) => {
  const { workspaceId: _workspaceId, ...survey } = done.payload;
  return updateSurveyContent({
    surveyId,
    body: { survey, references: done.references, updatedAt, triggers },
    authentication: owner(),
    requestId: "req_update",
    instance: `/api/internal/surveys/${surveyId}/content`,
    auditLog,
  });
};

export const storedSurvey = (surveyId: string) =>
  prisma.survey.findUniqueOrThrow({
    where: { id: surveyId },
    select: {
      name: true,
      status: true,
      styling: true,
      metadata: true,
      blocks: true,
      endings: true,
      updatedAt: true,
      triggers: { select: { actionClassId: true } },
    },
  });

export const headlineOf = (survey: { blocks: unknown }) =>
  (survey.blocks as typeof BLOCKS)[0].elements[0].headline.default;

/** The exported file with its first question reworded. */
export const reworded = (file: TFile, headline = "Which colour do you like?") =>
  editFile(file, (survey) => {
    const blocks = survey.blocks as { elements: { headline: Record<string, string> }[] }[];
    blocks[0].elements[0].headline = { "en-US": headline };
  });

beforeAll(async () => {
  fixture = await seedDashboardsFixture();
  const workspaceId = fixture.workspaceId;
  await prisma.language.create({ data: { code: "en-US", workspaceId } });
  const [checkout, pricing] = await Promise.all([
    prisma.actionClass.create({ data: { name: "Checkout", type: "code", key: "checkout", workspaceId } }),
    prisma.actionClass.create({ data: { name: "Pricing", type: "code", key: "pricing", workspaceId } }),
  ]);
  checkoutId = checkout.id;
  pricingId = pricing.id;
}, 120_000);

beforeEach(() => {
  entitlements.contacts = true;
  entitlements.externalUrls = true;
});

export { afterCommit, entitlements };
