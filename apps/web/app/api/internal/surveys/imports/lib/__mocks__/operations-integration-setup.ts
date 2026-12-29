import { createId } from "@paralleldrive/cuid2";
import { beforeAll, beforeEach, expect, vi } from "vitest";
import { prisma } from "@formbricks/database";
import type { TActionClassNoCodeConfig } from "@formbricks/types/action-classes";
import type { TBaseFilter, TSegmentConnector, TSegmentFilter } from "@formbricks/types/segment";
import type { TSurveyBlock } from "@formbricks/types/surveys/blocks";
import { TSurveyElementTypeEnum } from "@formbricks/types/surveys/constants";
import { exportSurveyOperation } from "@/app/api/internal/surveys/[surveyId]/export/lib/operations";
import { streamSurveyImport } from "@/app/api/internal/surveys/import/lib/operations";
import type { TV3AuditLog } from "@/app/api/v3/lib/types";
import { synchronizeAuthzedIntegrationFixture } from "@/integration/authzed";
import { type TDashboardsFixture, seedDashboardsFixture, sessionOf } from "@/integration/dashboards-fixture";
import { openSurveyImportUploadInProcess } from "@/modules/survey/import/core/__fixtures__/in-process-upload";
import { createSurveyImport } from "../operations";

/**
 * Importing a Formbricks file as a new survey (ENG-6850), seam 1, against real PostgreSQL, SpiceDB and
 * Redis: a survey exported from one organization is previewed from its bytes and created in another,
 * its references matched or created there in the survey's transaction, and nothing left behind when
 * the create fails.
 *
 * The plan's entitlements are the one boundary faked: contact targeting and external URLs are licence
 * questions this harness has no licence for.
 */

const entitlements = vi.hoisted(() => ({ contacts: true, externalUrls: true }));
const surveyLimit = vi.hoisted(() => ({ fail: false }));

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
// Fails the create at its last check before the write, after the references are in the transaction.
vi.mock("@/lib/survey/visibility/limit", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/survey/visibility/limit")>();
  return {
    ...original,
    assertWorkspaceSurveyLimit: async (workspaceId: string) => {
      if (surveyLimit.fail) throw new original.WorkspaceSurveyLimitError(1, 1);
      return original.assertWorkspaceSurveyLimit(workspaceId);
    },
  };
});

// i18next-icu's ESM build cannot construct IntlMessageFormat under Node's own module loader, so outside
// Next's bundler `t` returns messages uninterpolated. The import's names are checked in English with
// the en-US strings, interpolated as ICU would.
// The creator's response-alert subscription runs after the survey's commit; a test makes it fail once.
const afterCommit = vi.hoisted(() => ({ fail: false }));
vi.mock("@/lib/organization/service", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/organization/service")>();
  return {
    ...original,
    subscribeOrganizationMembersToSurveyResponses: async (
      ...args: Parameters<typeof original.subscribeOrganizationMembersToSurveyResponses>
    ) => {
      if (afterCommit.fail) {
        afterCommit.fail = false;
        throw new Error("subscription failed");
      }
      return original.subscribeOrganizationMembersToSurveyResponses(...args);
    },
  };
});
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
let sourceSurveyId: string;
export let exportedFile: Record<string, unknown>;

export const ENDING_ID = createId();
const BLOCK_ID = createId();
export const VARIABLE_ID = createId();
export const PRICING_CONFIG: TActionClassNoCodeConfig = {
  type: "pageView",
  urlFilters: [{ rule: "contains", value: "/pricing" }],
};

export const BLOCKS: TSurveyBlock[] = [
  {
    id: BLOCK_ID,
    name: "Block 1",
    elements: [
      {
        id: "satisfaction",
        type: TSurveyElementTypeEnum.OpenText,
        headline: { default: "What should we improve?", "de-DE": "Was sollen wir verbessern?" },
        required: true,
        inputType: "text",
        insightsEnabled: false,
        charLimit: { enabled: false },
      },
      {
        id: "nps",
        type: TSurveyElementTypeEnum.NPS,
        headline: { default: "How likely are you to recommend us?", "de-DE": "Wie wahrscheinlich?" },
        required: true,
        lowerLabel: { default: "Not likely", "de-DE": "Unwahrscheinlich" },
        upperLabel: { default: "Very likely", "de-DE": "Sehr wahrscheinlich" },
        isColorCodingEnabled: false,
      },
    ],
    logic: [
      {
        id: createId(),
        conditions: {
          id: createId(),
          connector: "and",
          conditions: [
            {
              id: createId(),
              leftOperand: { type: "element", value: "nps" },
              operator: "isLessThan",
              rightOperand: { type: "static", value: 5 },
            },
          ],
        },
        actions: [{ id: createId(), objective: "jumpToBlock", target: ENDING_ID }],
      },
    ],
  },
];

const filterLeaf = (resource: TSegmentFilter, connector: TSegmentConnector): TBaseFilter => ({
  id: createId(),
  connector,
  resource,
});

/** The users' session, with the owner made an owner of the foreign organization too. */
export const owner = () => sessionOf(fixture.users.owner);

const readEvents = async (response: Response) =>
  (await response.text())
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Record<string, unknown>);

/** Preview a file's bytes as the dialog uploads them, into `workspaceId`. */
export const preview = (workspaceId: string, content: unknown, name = "In-app survey.formbricks.json") =>
  streamSurveyImport({
    req: new Request("http://localhost/api/internal/surveys/import/stream", { method: "POST" }),
    authentication: owner(),
    workspaceId,
    file: new File([JSON.stringify(content)], name),
    requestId: "req_preview",
    instance: "/api/internal/surveys/import/stream",
  });

/** The `done` event of a preview that succeeded. */
export const previewDone = async (workspaceId: string, content: unknown) => {
  const response = await preview(workspaceId, content);
  expect(response.status).toBe(200);
  const done = (await readEvents(response)).find((event) => event.type === "done");
  if (!done) throw new Error("The preview did not finish");
  return done as {
    payload: Record<string, unknown>;
    references: Record<string, unknown>;
    report: { source: { kind: string }; issues: { code: string; params?: Record<string, unknown> }[] };
  };
};

export const auditLogStub = (): TV3AuditLog => ({
  action: "created",
  targetType: "survey",
  userId: fixture.users.owner,
  targetId: "unknown",
  organizationId: "unknown",
  status: "failure",
  userType: "user",
});

/** Create what a preview returned, as the dialog does: the draft without its workspace, and the references. */
export const commit = ({
  workspaceId,
  payload,
  references,
  idempotencyKey = createId(),
  auditLog,
}: {
  workspaceId: string;
  payload: Record<string, unknown>;
  references?: Record<string, unknown>;
  idempotencyKey?: string;
  auditLog?: TV3AuditLog;
}) => {
  const { workspaceId: _workspaceId, ...survey } = payload;
  return createSurveyImport({
    req: new Request("http://localhost/api/internal/surveys/imports", {
      method: "POST",
      headers: { "Idempotency-Key": `"${idempotencyKey}"` },
    }),
    authentication: owner(),
    body: { workspaceId, survey, ...(references ? { references } : {}) },
    requestId: "req_commit",
    instance: "/api/internal/surveys/imports",
    auditLog,
  });
};

export const surveyIdOf = (response: Response): string => {
  const location = response.headers.get("Location") ?? "";
  return location.slice(location.lastIndexOf("/") + 1);
};

/** Every row an import can leave in a workspace, counted. */
export const countReferences = async (workspaceId: string) => ({
  surveys: await prisma.survey.count({ where: { workspaceId } }),
  actionClasses: await prisma.actionClass.count({ where: { workspaceId } }),
  attributeKeys: await prisma.contactAttributeKey.count({ where: { workspaceId } }),
  languages: await prisma.language.count({ where: { workspaceId } }),
  embeddedData: await prisma.embeddedData.count({ where: { workspaceId } }),
});

beforeAll(async () => {
  fixture = await seedDashboardsFixture();
  const foreignOrganization = await prisma.workspace.findUniqueOrThrow({
    where: { id: fixture.foreignWorkspaceId },
    select: { organizationId: true },
  });
  await prisma.membership.create({
    data: {
      accepted: true,
      organizationId: foreignOrganization.organizationId,
      role: "owner",
      userId: fixture.users.owner,
    },
  });

  // The source: an app survey in two languages, with logic, a local and a shared hidden field, a
  // variable, a code and a no-code trigger, and targeting that names an attribute, a segment and surveys.
  const workspaceId = fixture.workspaceId;
  const [english, german] = await Promise.all([
    prisma.language.create({ data: { code: "en-US", workspaceId } }),
    prisma.language.create({ data: { code: "de-DE", alias: "German", workspaceId } }),
  ]);
  const [checkout, pricing] = await Promise.all([
    prisma.actionClass.create({ data: { name: "Checkout", type: "code", key: "checkout", workspaceId } }),
    prisma.actionClass.create({
      data: { name: "Pricing page", type: "noCode", noCodeConfig: PRICING_CONFIG, workspaceId },
    }),
  ]);
  await prisma.contactAttributeKey.create({
    data: { key: "plan", name: "Plan", description: "Billing plan", workspaceId },
  });
  const otherSegment = await prisma.segment.create({
    data: { title: "Power users", isPrivate: false, workspaceId, filters: [] },
  });
  const segment = await prisma.segment.create({
    data: {
      title: createId(),
      isPrivate: true,
      workspaceId,
      filters: [
        filterLeaf(
          {
            id: createId(),
            root: { type: "attribute", contactAttributeKey: "plan" },
            qualifier: { operator: "equals" },
            value: "pro",
          },
          null
        ),
        filterLeaf(
          {
            id: createId(),
            root: { type: "segment", segmentId: otherSegment.id },
            qualifier: { operator: "userIsIn" },
            value: otherSegment.id,
          },
          "and"
        ),
        filterLeaf(
          {
            id: createId(),
            root: { type: "surveyInteraction" },
            qualifier: { operator: "haveCompleted" },
            value: { surveyScope: "specific", surveyIds: [createId()], within: { amount: 30, unit: "days" } },
          },
          "and"
        ),
      ],
    },
  });
  const survey = await prisma.survey.create({
    data: {
      name: "In-app survey",
      type: "app",
      displayOption: "displayOnce",
      displayIntervalDays: 30,
      status: "inProgress",
      workspaceId,
      ownerId: fixture.users.owner,
      blocks: BLOCKS,
      endings: [{ id: ENDING_ID, type: "endScreen", headline: { default: "Thanks!", "de-DE": "Danke!" } }],
      segmentId: segment.id,
      languages: {
        create: [
          { languageId: english.id, default: true, enabled: true },
          { languageId: german.id, default: false, enabled: true },
        ],
      },
      triggers: { create: [{ actionClassId: checkout.id }, { actionClassId: pricing.id }] },
    },
    select: { id: true },
  });
  sourceSurveyId = survey.id;

  const [localField, sharedField, variable] = await Promise.all([
    prisma.embeddedData.create({
      data: { name: "channel", source: "ingested", dataType: "string", workspaceId, surveyId: survey.id },
    }),
    prisma.embeddedData.create({
      data: { key: "plan_tier", name: "Plan tier", source: "ingested", dataType: "string", workspaceId },
    }),
    prisma.embeddedData.create({
      data: {
        name: "score",
        source: "computed",
        dataType: "number",
        defaultValue: 0,
        workspaceId,
        surveyId: survey.id,
      },
    }),
  ]);
  await prisma.surveyEmbeddedData.createMany({
    data: [
      { workspaceId, surveyId: survey.id, embeddedDataId: localField.id, storageKey: "channel", order: 0 },
      { workspaceId, surveyId: survey.id, embeddedDataId: sharedField.id, storageKey: "plan_tier", order: 1 },
      { workspaceId, surveyId: survey.id, embeddedDataId: variable.id, storageKey: VARIABLE_ID, order: 2 },
    ],
  });

  await synchronizeAuthzedIntegrationFixture();

  const exported = await exportSurveyOperation({
    surveyId: sourceSurveyId,
    format: "json",
    authentication: owner(),
    requestId: "req_export",
    instance: `/api/internal/surveys/${sourceSurveyId}/export`,
  });
  if (exported.status !== 200) throw new Error(`fixture export failed with status ${exported.status}`);
  exportedFile = (await exported.json()) as Record<string, unknown>;
}, 120_000);

beforeEach(() => {
  entitlements.contacts = true;
  entitlements.externalUrls = true;
  surveyLimit.fail = false;
});

/** A draft as a document lane's preview returns it, named "(imported)" when it was previewed. */
export const documentDraft = (workspaceId: string) => ({
  workspaceId,
  name: "Visit survey (imported)",
  status: "inProgress",
  defaultLanguage: "en-US",
  blocks: [
    {
      id: createId(),
      name: "Block 1",
      elements: [
        {
          id: "visit_day",
          type: "openText",
          headline: { "en-US": "Which day did you visit?" },
          required: true,
          inputType: "text",
          charLimit: { enabled: false },
        },
      ],
    },
  ],
});

export { afterCommit, entitlements, surveyLimit };
