/**
 * Seeds the disposable resources the v3 OpenAPI contract tests mutate, and writes the id map the
 * Schemathesis hooks read (see docs/api-v3-reference/contract-tests/).
 *
 * Why a separate set of resources: Schemathesis executes one case per operation in no guaranteed
 * order, so pointing `DELETE /api/v3/surveys/{surveyId}` at the same survey `GET` reads would make
 * coverage depend on execution order. Every mutating operation therefore gets its own victim, which
 * keeps the read fixtures intact and lets the destructive operations answer their real 200/204 so
 * those response shapes are schema-checked too.
 *
 * Requires `db:seed` to have run first (the workspace and the trigger survey come from there). The
 * id map is written to docs/api-v3-reference/contract-tests/fixtures.json unless `--out` says
 * otherwise.
 */
import { createCipheriv, createHash, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { logger } from "@formbricks/logger";
import { loggableError } from "@formbricks/logger/loggable-error";
import type { TBaseFilters } from "@formbricks/types/segment";
import { type TSurveyBlocks } from "@formbricks/types/surveys/blocks";
import type { TWorkflowDefinition } from "@formbricks/workflows";
import { PrismaClient } from "../prisma";
import { createPrismaPgAdapter } from "../prisma-adapter";
import { SEED_CREDENTIALS, SEED_IDS } from "../seed/constants";
import { getWorkspaceDefaultBrandKitId, seedContractBrandKits } from "./contract-brand-kits";
import { seedContractFeedbackRecords } from "./contract-feedback-records";

const prisma = new PrismaClient({ adapter: createPrismaPgAdapter().adapter });

// This script writes rows and re-archives surveys by fixed id; same posture as seed.ts, which it
// depends on anyway. Refuse to run against a production database unless someone says otherwise.
if (process.env.NODE_ENV === "production" && process.env.ALLOW_SEED !== "true") {
  logger.error("ERROR: Seeding blocked in production. Set ALLOW_SEED=true to override.");
  process.exit(1);
}

/** Fixed ids so the hook map is static. Lowercase alphanumeric to satisfy the routes' `z.cuid2()`. */
const CONTRACT_IDS = {
  SURVEY_READ: "clctsurveyread0000000001",
  SURVEY_PATCH: "clctsurveypatch000000001",
  SURVEY_DELETE: "clctsurveydelete00000001",
  SURVEY_ARCHIVE: "clctsurveyarchive0000001",
  SURVEY_BLOCKS_EDIT: "clctsurveyblocksedit0001",
  SURVEY_BLOCKS_ORDER: "clctsurveyblocksorder001",
  SURVEY_RESTORE: "clctsurveyrestore0000001",
  SURVEY_VISIBILITY: "clctsurveyvisibility0001",
  SURVEY_VISIBILITY_PRIVATE: "clctsurveyvisibilityp001",
  SURVEY_PAUSE_CREATIVES: "clctsurveypausecreatives",
  // ENG-8495: the survey whose preview link the change and reset operations write.
  SURVEY_PREVIEW_LINK: "clctsurveypreviewlink001",
  EMBEDDED_DATA_LIBRARY: "clctembeddeddatalib00001",
  EMBEDDED_DATA_LOCAL: "clctembeddeddatalocal001",
  EMBEDDED_DATA_LOCAL_KEY: "clctembeddeddatascore001",
  EMBEDDED_DATA_BOOLEAN: "clctembeddeddatabool0001",
  EMBEDDED_DATA_BOOLEAN_KEY: "clctembeddeddataqualif01",
  WORKFLOW_PATCH: "clctworkflowpatch0000001",
  WORKFLOW_DELETE: "clctworkflowdelete000001",
  WORKFLOW_DUPLICATE: "clctworkflowduplicate001",
  WORKFLOW_ENABLE: "clctworkflowenable000001",
  WORKFLOW_DISABLE: "clctworkflowdisable00001",
  WORKFLOW_ARCHIVE: "clctworkflowarchive00001",
  WORKFLOW_UNARCHIVE: "clctworkflowunarchive001",
  WORKFLOW_TEST: "clctworkflowtest00000001",
  WORKFLOW_WEBHOOK: "clctworkflowwebhook00001",
  WORKFLOW_WEBHOOK_REGENERATE: "clctworkflowwebhookrgn01",
  WORKFLOW_WEBHOOK_SAMPLE: "clctworkflowwebhooksmp01",
  WORKFLOW_TEST_RUN: "clctworkflowtestrun00001",
  ACTION_CLASS_READ: "clctactionclassread00001",
  RESPONSE_READ: "clctresponseread00000001",
  RESPONSE_OUTCOME: "clctresponseoutcome00001",
  ATTRIBUTE_KEY_PLAN: "clctattributekeyplan0001",
  // ENG-7746: the custom attribute keys the single-key writes change and delete.
  ATTRIBUTE_KEY_PATCH: "clctattributekeypatch001",
  ATTRIBUTE_KEY_DELETE: "clctattributekeydelete01",
  CONTACT_READ: "clctcontactread000000001",
  // ENG-7746: the contacts the single-contact writes change and delete.
  CONTACT_PATCH: "clctcontactpatch00000001",
  CONTACT_DELETE: "clctcontactdelete0000001",
  SEGMENT_READ: "clctsegmentread000000001",
  // ENG-7746: the shared segment the patch survey is targeted with, and the one its `targetSavedSegment`
  // example moves it to.
  SEGMENT_TARGETING: "clctsegmenttargeting0001",
  SEGMENT_ATTACH: "clctsegmentattach0000001",
  // ENG-7746: the shared segments the single-segment writes change and delete.
  SEGMENT_PATCH: "clctsegmentpatch00000001",
  SEGMENT_DELETE: "clctsegmentdelete0000001",
  // ENG-7746: the contact directories the directory writes rename, archive and restore.
  CONTACT_DIRECTORY_PATCH: "clctcontactdirpatch00001",
  CONTACT_DIRECTORY_ARCHIVE: "clctcontactdirarchive001",
  CONTACT_DIRECTORY_RESTORE: "clctcontactdirrestore001",
  // ENG-7746: the directory the unlink names, which the seed workspace never uses.
  CONTACT_DIRECTORY_UNLINK: "clctcontactdirunlink0001",
  DATASET: "clctdataset0000000000001",
  CHART_READ: "clctchartread00000000001",
  OPEN_FILTER: "clctopenfilter0000000001",
  CHART_PATCH: "clctchartpatch0000000001",
  CHART_DELETE: "clctchartdelete000000001",
  CHART_DUPLICATE: "clctchartduplicate000001",
  CHART_WIDGET_ADD: "clctchartwidgetadd000001",
  CHART_REPOINT: "clctchartrepoint00000001",
  CHART_RESPONSE_TABLE: "clctchartresptable000001",
  CHART_KEY_DRIVERS: "clctchartkeydrivers00001",
  DASHBOARD_READ: "clctdashboardread0000001",
  DASHBOARD_RENAME: "clctdashboardrename00001",
  DASHBOARD_DELETE: "clctdashboarddelete00001",
  DASHBOARD_DUPLICATE: "clctdashboarddupl0000001",
  DASHBOARD_REPLACE: "clctdashboardreplace0001",
  DASHBOARD_WIDGETS: "clctdashboardwidgets0001",
  DASHBOARD_FILTER: "clctdashboardfilter00001",
  DASHBOARD_LOCKED_FILTER: "clctdashboardlocked00001",
  WIDGET_READ: "clctwidgetread0000000001",
  WIDGET_KEY_DRIVERS: "clctwidgetkeydrivers0001",
  WIDGET_REPLACE: "clctwidgetreplace0000001",
  WIDGET_PATCH: "clctwidgetpatch000000001",
  WIDGET_DELETE: "clctwidgetdelete00000001",
  // Every dashboard has a page (ENG-7480): each fixture dashboard's first page, and a dashboard whose
  // pages the page operations rename and delete.
  PAGE_READ: "clctpageread000000000001",
  PAGE_RENAME: "clctpagerename0000000001",
  PAGE_DELETE_DASHBOARD: "clctpagedelete0000000001",
  PAGE_DUPLICATE: "clctpageduplicate0000001",
  PAGE_REPLACE: "clctpagereplace000000001",
  PAGE_WIDGETS: "clctpagewidgets000000001",
  DASHBOARD_PAGES: "clctdashboardpages000001",
  PAGE_KEEP: "clctpagekeep000000000001",
  PAGE_PATCH: "clctpagepatch00000000001",
  PAGE_REMOVE: "clctpageremove0000000001",
  CREATIVE_READ: "clctcreativeread00000001",
  CREATIVE_PATCH: "clctcreativepatch0000001",
  CREATIVE_DELETE: "clctcreativedelete000001",
  CREATIVE_ARCHIVE: "clctcreativearchive00001",
  CREATIVE_RESTORE: "clctcreativerestore00001",
  CREATIVE_DUPLICATE: "clctcreativeduplicate001",
  CREATIVE_PAUSE: "clctcreativepause0000001",
  CREATIVE_POPUP: "clctcreativepopup0000001",
  CREATIVE_POPUP_OPENER: "clctcreativepopupopener1",
  // Survey invites (ENG-7789): one per write operation, plus an opened, a completed and a revoked one on
  // the read survey, so the reads return every status shape.
  INVITE_READ: "clctinviteread0000000001",
  INVITE_UPDATE: "clctinviteupdate00000001",
  INVITE_REVOKE: "clctinviterevoke00000001",
  INVITE_DELETE: "clctinvitedelete00000001",
  INVITE_OPENED: "clctinviteopened00000001",
  INVITE_COMPLETED: "clctinvitecompleted00001",
  INVITE_REVOKED: "clctinviterevoked0000001",
  RESPONSE_INVITE_COMPLETED: "clctresponseinvitecmp001",
  // Distributions (ENG-8345): Links on the read survey, one per write operation in the status it starts
  // from, beside the Survey link the database makes for the survey.
  DISTRIBUTION_READ: "clctdistread000000000001",
  DISTRIBUTION_PATCH: "clctdistpatch00000000001",
  DISTRIBUTION_DELETE: "clctdistdelete0000000001",
  DISTRIBUTION_PUBLISH: "clctdistpublish000000001",
  DISTRIBUTION_PAUSE: "clctdistpause00000000001",
  DISTRIBUTION_RESUME: "clctdistresume0000000001",
  DISTRIBUTION_ARCHIVE: "clctdistarchive000000001",
  DISTRIBUTION_UNARCHIVE: "clctdistunarchive0000001",
  BRAND_KIT_PATCH: "clctbrandkitpatch0000001",
  BRAND_KIT_DELETE: "clctbrandkitdelete000001",
} as const;

/** The custom attribute the contact list and the distinct-values endpoint are exercised against. */
const CONTRACT_ATTRIBUTE_KEY = "contractFixturePlan";

/**
 * Pinned `updatedAt` for every seeded survey, so the block operations' `expectedUpdatedAt` override can
 * name it. Their documented request examples carry a fixed timestamp, and the hook only rewrites keys the
 * overrides name — left alone, every example call answers 409 and neither operation's 200 is ever
 * schema-checked. Once a run's first edit lands the row moves on and later cases answer 409, which is
 * documented too.
 */
const CONTRACT_FIXTURE_UPDATED_AT = new Date("2026-04-21T10:00:00.000Z");

/**
 * Where the id map goes. Defaults to the contract-tests directory that reads it, resolved from this
 * file rather than the working directory — `pnpm --filter` runs scripts from the package root, so a
 * caller-supplied relative path would mean something different from what the caller typed.
 */
function getOutPath(): string {
  const index = process.argv.indexOf("--out");
  const override = index === -1 ? undefined : process.argv[index + 1];

  // A trailing `--out` with no value is otherwise indistinguishable from no `--out` at all: the map
  // would be written to the default path — the very file the caller was redirecting away from — with no
  // diagnostic. Easy to hit with `--out "$SOME_UNSET_VAR"`, so fail loudly instead.
  if (index !== -1 && !override) {
    throw new Error("--out requires a path argument.");
  }

  if (override) {
    return resolve(process.cwd(), override);
  }

  return fileURLToPath(
    new URL("../../../../docs/api-v3-reference/contract-tests/fixtures.json", import.meta.url)
  );
}

/**
 * Languages the `lang` examples on `GET /api/v3/surveys/{surveyId}` ask for. The endpoint answers a
 * documented 400 for a language the survey does not configure, so without these the whole operation
 * only ever exercises its error path and the survey resource schema — the largest in the contract —
 * is never validated.
 */
const READ_SURVEY_LANGUAGES = ["en-US", "de-DE", "pt-PT", "zh-Hans", "zh-Hans-CN"] as const;

async function seedSurveyLanguages(surveyId: string, codes: readonly string[]): Promise<void> {
  for (const [index, code] of codes.entries()) {
    const language = await prisma.language.upsert({
      where: { workspaceId_code: { workspaceId: SEED_IDS.WORKSPACE, code } },
      update: {},
      create: { code, workspaceId: SEED_IDS.WORKSPACE },
    });

    await prisma.surveyLanguage.upsert({
      where: { languageId_surveyId: { languageId: language.id, surveyId } },
      update: { enabled: true, default: index === 0 },
      create: { languageId: language.id, surveyId, enabled: true, default: index === 0 },
    });
  }
}

/**
 * A Form fields question on the read survey, so `GET /api/v3/surveys/{surveyId}` returns a `fields` list
 * and the response reads return a per-field answer, both checked against the contract.
 */
const READ_SURVEY_FORM = {
  id: "organization",
  type: "formFields",
  headline: { default: "Contract fixture form" },
  required: false,
  fields: [
    {
      id: "name",
      label: { default: "Organization name" },
      required: false,
      inputType: "text",
      code: "org_1",
    },
    { id: "website", label: { default: "Website" }, required: false, inputType: "url", code: "org_2" },
  ],
} as const;

/**
 * One response on the read survey, so the three response reads have something to return.
 *
 * Without it `GET /api/v3/responses` and `/count` answer a valid but empty page, and
 * `GET /{responseId}` has no id to fetch — all schema-conformant, and none of it exercising the
 * payload the contract actually describes. The answer is keyed by the read survey's own element id
 * so it resolves into `answers[]` rather than landing in `unresolved[]`, which is the difference
 * between checking the envelope and checking the response body.
 *
 * `ttc` is present because `durationSeconds` is the one optional member of the payload, and absent
 * timing is the case that omits it — seeding timing exercises the other branch.
 *
 * The destructive response operations are not seeded here: their gates open on their own tickets,
 * and each will want its own victim for the reason this file's header gives.
 */
async function seedResponse(id: string, surveyId: string): Promise<void> {
  const elementId = `${surveyId}element`;
  const fields = {
    surveyId,
    finished: true,
    // The survey's own default code, not `"default"`. `"default"` is a legitimate stored value — the
    // contract says so (`ResponseBase.yml`) and three app surfaces guard on it — but it is the wrong
    // fixture here: it matches none of the survey's declared languages, so `resolveV3LabelContext`
    // took the unrecognised-language fallback and the one row the contract suite validates exercised
    // the fallback branch in every body. `z.string().nullable()` accepts that, so nothing failed — the
    // fixture was schema-valid and had quietly stopped describing the ordinary payload.
    language: READ_SURVEY_LANGUAGES[0],
    data: {
      [elementId]: "Contract fixture answer",
      [READ_SURVEY_FORM.id]: { name: "Contract Inc.", website: "https://example.com" },
    },
    ttc: { [elementId]: 1500, _total: 1500 },
    meta: { source: "link" },
    // ENG-6973: a calculated true/false field's stored boolean, so the read returns a boolean
    // `embeddedData` value and the contract checks it. Both fixture responses are on the read survey,
    // which declares the field.
    variables: { [CONTRACT_IDS.EMBEDDED_DATA_BOOLEAN_KEY]: true },
  };

  await prisma.response.upsert({
    where: { id },
    update: fields,
    create: { id, ...fields },
  });
}

/**
 * Block and element ids the block-edit fixture is seeded with: the ones the documented request examples
 * of `PATCH /api/v3/surveys/{surveyId}/blocks` name. The alternative — a generic `id` override in the
 * hook — rewrites every `id` key in the example recursively, so the update's *element* id becomes the
 * block id (a cross-namespace `duplicate_identifier` 422) and the insert's new block id becomes an
 * existing one (another 422). Seeding the example's ids instead lets the update example answer 200
 * against a non-draft survey, whose element ids are immutable and therefore have to match too.
 */
const BLOCK_EDIT_EXAMPLE_BLOCKS = [
  { id: "k1p9wq2m4x7c3v8b5n6t0j2r", elementId: "satisfaction" },
  { id: "n7m4q8w2e6r0t3y5u1i9o2p4", elementId: "followup_seed" },
] as const;

async function seedSurvey(
  id: string,
  name: string,
  archived: boolean,
  // The block operations need at least two blocks: one to address and one left over, since removing
  // the last block is (correctly) rejected.
  blockCount = 1,
  blockIds?: readonly { id: string; elementId: string }[],
  /** Added after the first block's own question. */
  extraElements: readonly object[] = []
): Promise<void> {
  const blocks = Array.from({ length: blockCount }, (_unused, index) => ({
    id: blockIds?.[index]?.id ?? (index === 0 ? `${id}block` : `${id}block${String(index + 1)}`),
    name: `Main Block ${String(index + 1)}`,
    elements: [
      {
        id:
          blockIds?.[index]?.elementId ?? (index === 0 ? `${id}element` : `${id}element${String(index + 1)}`),
        type: "openText",
        headline: { default: "Contract fixture question" },
        required: false,
      },
      ...(index === 0 ? extraElements : []),
    ],
  })) as unknown as TSurveyBlocks;

  const fields = {
    name,
    workspaceId: SEED_IDS.WORKSPACE,
    status: "inProgress" as const,
    type: "link" as const,
    blocks,
    archivedAt: archived ? new Date() : null,
    updatedAt: CONTRACT_FIXTURE_UPDATED_AT,
  };

  await prisma.survey.upsert({ where: { id }, update: fields, create: { id, ...fields } });
}

/**
 * Typed Embedded Data on the read survey (ENG-6930): a workspace library field it links by key and a
 * computed field of its own, so `GET /api/v3/surveys/{surveyId}` returns a populated `embeddedFields`
 * (and the legacy pair derived from it) and the contract checks both entry shapes. A second computed
 * field is true/false (ENG-6973), with a Set value step that assigns it True, so the read also returns
 * that type and the step's boolean value. The library key is
 * the one the `linkLibraryField` example of `PATCH /api/v3/surveys/{surveyId}` names, so that example
 * links a field that exists instead of answering its documented 400.
 */
async function seedEmbeddedData(surveyId: string): Promise<void> {
  const library = {
    key: "plan_tier",
    name: "Plan tier",
    source: "ingested" as const,
    dataType: "string" as const,
    defaultValue: "free",
    locked: true,
    surveyId: null,
    workspaceId: SEED_IDS.WORKSPACE,
  };
  const local = {
    key: null,
    name: "score",
    source: "computed" as const,
    dataType: "number" as const,
    defaultValue: 0,
    locked: false,
    surveyId,
    workspaceId: SEED_IDS.WORKSPACE,
  };
  const trueFalse = {
    key: null,
    name: "qualified",
    source: "computed" as const,
    dataType: "boolean" as const,
    defaultValue: false,
    locked: false,
    surveyId,
    workspaceId: SEED_IDS.WORKSPACE,
  };

  await prisma.embeddedData.upsert({
    where: { id: CONTRACT_IDS.EMBEDDED_DATA_LIBRARY },
    update: library,
    create: { id: CONTRACT_IDS.EMBEDDED_DATA_LIBRARY, ...library },
  });
  await prisma.embeddedData.upsert({
    where: { id: CONTRACT_IDS.EMBEDDED_DATA_LOCAL },
    update: local,
    create: { id: CONTRACT_IDS.EMBEDDED_DATA_LOCAL, ...local },
  });
  await prisma.embeddedData.upsert({
    where: { id: CONTRACT_IDS.EMBEDDED_DATA_BOOLEAN },
    update: trueFalse,
    create: { id: CONTRACT_IDS.EMBEDDED_DATA_BOOLEAN, ...trueFalse },
  });

  const links = [
    { embeddedDataId: CONTRACT_IDS.EMBEDDED_DATA_LIBRARY, storageKey: "plan_tier", order: 0 },
    // A computed field's storage key is its legacy variable id, so it has to be a cuid2.
    {
      embeddedDataId: CONTRACT_IDS.EMBEDDED_DATA_LOCAL,
      storageKey: CONTRACT_IDS.EMBEDDED_DATA_LOCAL_KEY,
      order: 1,
    },
    {
      embeddedDataId: CONTRACT_IDS.EMBEDDED_DATA_BOOLEAN,
      storageKey: CONTRACT_IDS.EMBEDDED_DATA_BOOLEAN_KEY,
      order: 2,
    },
  ];
  for (const link of links) {
    await prisma.surveyEmbeddedData.upsert({
      where: { surveyId_embeddedDataId: { surveyId, embeddedDataId: link.embeddedDataId } },
      update: { storageKey: link.storageKey, order: link.order },
      create: { surveyId, workspaceId: SEED_IDS.WORKSPACE, ...link },
    });
  }

  // The Set value step. No condition, so it runs for every respondent.
  const { blocks } = await prisma.survey.findUniqueOrThrow({
    where: { id: surveyId },
    select: { blocks: true },
  });
  const [firstBlock, ...otherBlocks] = blocks;
  const logic: TSurveyBlocks[number]["logic"] = [
    {
      id: `${surveyId}logic`,
      conditions: { id: `${surveyId}group`, connector: "and", conditions: [] },
      actions: [
        {
          id: `${surveyId}action`,
          objective: "calculate",
          variableId: CONTRACT_IDS.EMBEDDED_DATA_BOOLEAN_KEY,
          operator: "assign",
          value: { type: "static", value: true },
        },
      ],
    },
  ];
  await prisma.survey.update({
    where: { id: surveyId },
    data: { blocks: [{ ...firstBlock, logic }, ...otherBlocks], updatedAt: CONTRACT_FIXTURE_UPDATED_AT },
  });
}

/**
 * Custom CSS on the read survey and the workspace (ENG-3641), so `GET /api/v3/surveys/{surveyId}` and
 * `GET /api/v3/workspaces/{workspaceId}/custom-css` return a populated `customCss` (and `previous`) rather
 * than `null`, and their schemas are validated against real values. Seeded under processor version 0 —
 * older than any real processor — so the workspace read also exercises the reprocess path behind
 * `status`. Synthetic CSS only; never a customer stylesheet.
 */
const CONTRACT_CUSTOM_CSS = {
  light: {
    source: '[data-fb-part="headline"] { font-weight: 600; }',
    compiled: '@layer fb-survey { #fbjs [data-fb-part="headline"] { font-weight: 600 !important; } }',
  },
  dark: {
    source: '#fbjs[data-appearance="dark"] { --acme-ink: #e6eef5; }',
    compiled: '@layer fb-survey-dark { #fbjs[data-appearance="dark"] { --acme-ink: #e6eef5 !important; } }',
  },
  processorVersion: 0,
};

async function seedCustomCss(readSurveyId: string): Promise<void> {
  await prisma.survey.update({
    where: { id: readSurveyId },
    data: { customCss: CONTRACT_CUSTOM_CSS, updatedAt: CONTRACT_FIXTURE_UPDATED_AT },
  });
  // The workspace CSS is its Workspace default kit's (ADR-0067).
  await prisma.brandKit.update({
    where: { id: await getWorkspaceDefaultBrandKitId(prisma, SEED_IDS.WORKSPACE) },
    data: {
      customCss: {
        ...CONTRACT_CUSTOM_CSS,
        light: {
          source: CONTRACT_CUSTOM_CSS.light.source,
          compiled: CONTRACT_CUSTOM_CSS.light.compiled.replace("fb-survey", "fb-workspace"),
        },
        dark: null,
      },
      customCssPrevious: { light: null, dark: CONTRACT_CUSTOM_CSS.dark, processorVersion: 0 },
    },
  });
}

/**
 * One contact with a custom string attribute, and one public segment, in the seed workspace's contact
 * directory, so `GET /api/v3/contact-directories/{contactDirectoryId}/contacts`,
 * `…/contacts/attribute-values` and `…/segments` return a populated item rather than an empty page (which validates the envelope and never the resource). The segment is
 * `isPrivate: false` because private segments are never listed. It is attached to no survey on
 * purpose: attaching it to a fixture survey would change that survey's targeting and with it the
 * survey operations' responses.
 */
async function seedContactsAndSegment(): Promise<void> {
  const attributeKey = await prisma.contactAttributeKey.upsert({
    where: { key_workspaceId: { key: CONTRACT_ATTRIBUTE_KEY, workspaceId: SEED_IDS.WORKSPACE } },
    update: {},
    create: {
      id: CONTRACT_IDS.ATTRIBUTE_KEY_PLAN,
      key: CONTRACT_ATTRIBUTE_KEY,
      name: "Contract fixture plan",
      description: "Disposable fixture for the v3 API contract tests.",
      type: "custom",
      dataType: "string",
      workspaceId: SEED_IDS.WORKSPACE,
    },
  });
  // The seed workspace's default keys belong to its contact directory, with no workspace of origin.
  const emailKey = await prisma.contactAttributeKey.findFirst({
    where: { key: "email", directory: { workspaces: { some: { id: SEED_IDS.WORKSPACE } } } },
    select: { id: true },
  });

  await prisma.contact.upsert({
    where: { id: CONTRACT_IDS.CONTACT_READ },
    update: {},
    create: { id: CONTRACT_IDS.CONTACT_READ, workspaceId: SEED_IDS.WORKSPACE },
  });

  const values = [
    { attributeKeyId: attributeKey.id, value: "Enterprise" },
    ...(emailKey ? [{ attributeKeyId: emailKey.id, value: "contract-fixture@example.com" }] : []),
  ];
  for (const { attributeKeyId, value } of values) {
    await prisma.contactAttribute.upsert({
      where: { contactId_attributeKeyId: { contactId: CONTRACT_IDS.CONTACT_READ, attributeKeyId } },
      update: { value },
      create: { contactId: CONTRACT_IDS.CONTACT_READ, attributeKeyId, value },
    });
  }

  const segmentFields = {
    title: "Contract fixture — segment",
    description: "Disposable fixture for the v3 API contract tests.",
    isPrivate: false,
    // One attribute rule and one survey-interaction rule, so the response carries both filter
    // shapes the schema documents. `any` scope names no survey, so no survey's targeting changes.
    filters: [
      {
        id: "clctsegfilterattribute01",
        connector: null,
        resource: {
          id: "clctsegfilterattrres0001",
          root: { type: "attribute", contactAttributeKey: CONTRACT_ATTRIBUTE_KEY },
          qualifier: { operator: "equals" },
          value: "Enterprise",
        },
      },
      {
        id: "clctsegfilterinteract001",
        connector: "and",
        resource: {
          id: "clctsegfilterinterres001",
          root: { type: "surveyInteraction" },
          qualifier: { operator: "haveCompleted" },
          value: { surveyScope: "any", surveyIds: [], within: { amount: 30, unit: "days" } },
        },
      },
    ] satisfies TBaseFilters,
    workspaceId: SEED_IDS.WORKSPACE,
  };
  await prisma.segment.upsert({
    where: { id: CONTRACT_IDS.SEGMENT_READ },
    update: segmentFields,
    create: { id: CONTRACT_IDS.SEGMENT_READ, ...segmentFields },
  });
}

/** The email `createContactV3` creates a contact with; the seed frees it, so each run's create answers 201. */
const CONTRACT_CREATE_CONTACT_EMAIL = "contract-create@example.com";

/**
 * ENG-7746: the single-contact writes. `patchContactV3` changes a contact of its own, put back to the
 * pinned `updatedAt` on every run so its `expectedUpdatedAt` holds; `deleteContactV3` removes one the
 * seed recreates (the seed workspace's directory is used by no other workspace, so the delete is not
 * refused as shared); and `createContactV3`'s email is freed, so the create isn't a 409 from the run before.
 */
async function seedContactWrites(contactDirectoryId: string): Promise<void> {
  const emailKey = await prisma.contactAttributeKey.findFirst({
    where: { key: "email", directoryId: contactDirectoryId },
    select: { id: true },
  });
  if (!emailKey) {
    throw new Error(`Contact directory ${contactDirectoryId} has no email key — re-run \`db:seed\`.`);
  }

  await prisma.contact.deleteMany({
    where: {
      directoryId: contactDirectoryId,
      attributes: { some: { attributeKeyId: emailKey.id, value: CONTRACT_CREATE_CONTACT_EMAIL } },
    },
  });

  for (const [id, email] of [
    [CONTRACT_IDS.CONTACT_PATCH, "contract-patch@example.com"],
    [CONTRACT_IDS.CONTACT_DELETE, "contract-delete@example.com"],
  ] as const) {
    await prisma.contact.upsert({
      where: { id },
      update: { updatedAt: CONTRACT_FIXTURE_UPDATED_AT },
      create: { id, workspaceId: SEED_IDS.WORKSPACE, updatedAt: CONTRACT_FIXTURE_UPDATED_AT },
    });
    await prisma.contactAttribute.upsert({
      where: { contactId_attributeKeyId: { contactId: id, attributeKeyId: emailKey.id } },
      update: { value: email },
      create: { contactId: id, attributeKeyId: emailKey.id, value: email },
    });
  }
}

/** The title `createSegmentV3` creates a segment with; the seed frees it, so each run's create answers 201. */
const CONTRACT_CREATE_SEGMENT_TITLE = "Contract fixture — created segment";

/**
 * ENG-7746: the single-segment writes. `patchSegmentV3` changes a shared segment of its own, put back to its
 * title and the pinned `updatedAt` on every run so its `expectedUpdatedAt` holds; `deleteSegmentV3` removes
 * one the seed recreates, used by no survey and nested in no segment, so the delete is not refused as in use;
 * and `createSegmentV3`'s title is freed, so the create isn't a 409 from the run before. Each filters on the
 * contract attribute key, which the directory has, or every write is the documented 422.
 */
async function seedSegmentWrites(contactDirectoryId: string): Promise<void> {
  await prisma.segment.deleteMany({
    where: { directoryId: contactDirectoryId, title: CONTRACT_CREATE_SEGMENT_TITLE },
  });

  for (const [id, title] of [
    [CONTRACT_IDS.SEGMENT_PATCH, "Contract fixture — segment to patch"],
    [CONTRACT_IDS.SEGMENT_DELETE, "Contract fixture — segment to delete"],
  ] as const) {
    const fields = {
      title,
      description: "Disposable fixture for the v3 API contract tests.",
      isPrivate: false,
      filters: [
        {
          id: `${id}f`,
          connector: null,
          resource: {
            id: `${id}r`,
            root: { type: "attribute", contactAttributeKey: CONTRACT_ATTRIBUTE_KEY },
            qualifier: { operator: "equals" },
            value: "Enterprise",
          },
        },
      ] satisfies TBaseFilters,
      workspaceId: SEED_IDS.WORKSPACE,
      directoryId: contactDirectoryId,
      updatedAt: CONTRACT_FIXTURE_UPDATED_AT,
    };
    await prisma.segment.upsert({ where: { id }, update: fields, create: { id, ...fields } });
  }
}

/** The key `createContactAttributeKeyV3` creates; the seed frees it, so each run's create answers 201. */
const CONTRACT_CREATE_ATTRIBUTE_KEY = "contract_created_key";

/**
 * ENG-7746: the single attribute key writes. `patchContactAttributeKeyV3` changes a custom key of its own,
 * put back to its name, description and the pinned `updatedAt` on every run so its `expectedUpdatedAt`
 * holds; `deleteContactAttributeKeyV3` removes one the seed recreates, which no segment filter names, so
 * the delete is not refused as in use; and `createContactAttributeKeyV3`'s key is freed, so the create
 * isn't a 409 from the run before.
 */
async function seedAttributeKeyWrites(contactDirectoryId: string): Promise<void> {
  await prisma.contactAttributeKey.deleteMany({
    where: { directoryId: contactDirectoryId, key: CONTRACT_CREATE_ATTRIBUTE_KEY },
  });

  for (const [id, key, name] of [
    [CONTRACT_IDS.ATTRIBUTE_KEY_PATCH, "contract_patch_key", "Contract fixture — key to patch"],
    [CONTRACT_IDS.ATTRIBUTE_KEY_DELETE, "contract_delete_key", "Contract fixture — key to delete"],
  ] as const) {
    const fields = {
      name,
      description: "Disposable fixture for the v3 API contract tests.",
      updatedAt: CONTRACT_FIXTURE_UPDATED_AT,
    };
    await prisma.contactAttributeKey.upsert({
      where: { id },
      update: fields,
      create: {
        id,
        key,
        type: "custom",
        dataType: "string",
        workspaceId: SEED_IDS.WORKSPACE,
        directoryId: contactDirectoryId,
        ...fields,
      },
    });
  }
}

/** The name `createContactDirectoryV3` creates a directory with; the seed frees it, so each run's create answers 201. */
const CONTRACT_CREATE_CONTACT_DIRECTORY_NAME = "Contract fixture — created directory";

/**
 * ENG-7746: the contact directory writes, each on a directory of its own that no workspace uses, so none
 * is the documented 409 for linked workspaces. `patchContactDirectoryV3` renames one put back to its name
 * and the pinned `updatedAt` on every run, so its `expectedUpdatedAt` holds; `archiveContactDirectoryV3`
 * archives one the seed puts back to active, and `restoreContactDirectoryV3` restores one the seed puts
 * back to archived. `unlinkContactDirectoryWorkspaceV3` unlinks the seed workspace from one it never
 * uses, so every run is the documented 204 and the workspace keeps its own directory for the other
 * operations. The directory `createContactDirectoryV3` made last run is deleted (with its default
 * keys, by cascade), so the create isn't a 409 from the run before.
 */
async function seedContactDirectoryWrites(): Promise<void> {
  await prisma.contactDirectory.deleteMany({
    where: { organizationId: SEED_IDS.ORGANIZATION, name: CONTRACT_CREATE_CONTACT_DIRECTORY_NAME },
  });

  for (const [id, name, isArchived] of [
    [CONTRACT_IDS.CONTACT_DIRECTORY_PATCH, "Contract fixture — directory to rename", false],
    [CONTRACT_IDS.CONTACT_DIRECTORY_ARCHIVE, "Contract fixture — directory to archive", false],
    [CONTRACT_IDS.CONTACT_DIRECTORY_RESTORE, "Contract fixture — directory to restore", true],
    [CONTRACT_IDS.CONTACT_DIRECTORY_UNLINK, "Contract fixture — directory to unlink from", false],
  ] as const) {
    const fields = { name, isArchived, updatedAt: CONTRACT_FIXTURE_UPDATED_AT };
    await prisma.contactDirectory.upsert({
      where: { id },
      update: fields,
      create: { id, organizationId: SEED_IDS.ORGANIZATION, matchingKey: "email", ...fields },
    });
  }
}

/**
 * ENG-7746: the patch survey is an app survey on a shared segment, so `PATCH /api/v3/surveys/{surveyId}`
 * answers with both `targeting` shapes: `{ segmentId }` while the survey is on a saved segment (every
 * example that leaves targeting alone, and `targetSavedSegment`, which the overrides point at
 * `SEGMENT_ATTACH`), and `{ filters }` once `detachToOwnFilters` gives it filters of its own. A draft, so
 * it needs no trigger (an app survey that isn't a draft needs one). Both segments name no survey in their
 * filters and are seeded without filters, so moving the survey between them changes nothing else. Re-run,
 * the seed puts the survey back on `SEGMENT_TARGETING`; the private segment a detach left is reused by the
 * next one.
 */
async function seedPatchSurveyTargeting(): Promise<void> {
  for (const [id, title] of [
    [CONTRACT_IDS.SEGMENT_TARGETING, "Contract fixture — survey targeting"],
    [CONTRACT_IDS.SEGMENT_ATTACH, "Contract fixture — segment to target"],
  ] as const) {
    const fields = {
      title,
      description: "Disposable fixture for the v3 API contract tests.",
      isPrivate: false,
      filters: [] satisfies TBaseFilters,
      workspaceId: SEED_IDS.WORKSPACE,
    };
    await prisma.segment.upsert({ where: { id }, update: fields, create: { id, ...fields } });
  }
  await prisma.survey.update({
    where: { id: CONTRACT_IDS.SURVEY_PATCH },
    data: {
      type: "app",
      status: "draft",
      segment: { connect: { id: CONTRACT_IDS.SEGMENT_TARGETING } },
      updatedAt: CONTRACT_FIXTURE_UPDATED_AT,
    },
  });
}

/**
 * The Webhook Secret URL token of the webhook fixtures (ENG-7177). Not a secret: it only opens disposable
 * fixture workflows in a throwaway contract-test database. Stored, like a real one, only as its hash.
 */
const CONTRACT_WEBHOOK_TOKEN = "contractFixtureWebhook1";

async function seedWorkflow(
  id: string,
  name: string,
  status: "draft" | "enabled" | "disabled" | "archived",
  triggerType: "response.completed" | "webhook" = "response.completed"
): Promise<void> {
  const triggerId = `${id}trigger`;
  const actionId = `${id}action`;

  const definition: TWorkflowDefinition = {
    schemaVersion: 1,
    entryNodeId: triggerId,
    trigger:
      triggerType === "webhook"
        ? { id: triggerId, type: "trigger", triggerType, config: {}, ui: { position: { x: 220, y: 80 } } }
        : {
            id: triggerId,
            type: "trigger",
            triggerType,
            config: { surveyId: SEED_IDS.SURVEY_KITCHEN_SINK, endingCardIds: [] },
            ui: { position: { x: 220, y: 80 } },
          },
    nodes: [
      {
        id: actionId,
        type: "action",
        actionType: "send_email",
        label: "Send email",
        config: {
          // Must be a workspace MEMBER, not an arbitrary address: `enable` and `testWorkflow` run the
          // ENG-2029 recipient allowlist (`verifyRecipientsAllowed` → `getWorkspaceMemberEmails`), so a
          // non-member recipient makes enable answer 422 `workflow_not_executable` and testWorkflow
          // answer `{ok:false, recipient_not_allowed}`. Both are documented, so the suite would stay
          // green while never schema-checking the success bodies these fixtures exist for. The admin is
          // the organization owner, so it passes.
          to: SEED_CREDENTIALS.ADMIN.email,
          from: "team@example.com",
          replyTo: [],
          subject: "Contract fixture",
          body: "Contract fixture body.",
          attachResponseData: false,
        },
        ui: { position: { x: 220, y: 200 } },
      },
    ],
    edges: [{ id: `${id}edge`, source: triggerId, target: actionId }],
  };

  const fields = {
    name,
    description: "Disposable fixture for the v3 API contract tests.",
    status,
    definition,
    workspaceId: SEED_IDS.WORKSPACE,
    // Hash only: the encrypted copy needs the app's ENCRYPTION_KEY, so `GET /webhook` on a fixture answers
    // its documented 422 until `regenerate` has issued a full token.
    webhookTokenHash:
      triggerType === "webhook" ? createHash("sha256").update(CONTRACT_WEBHOOK_TOKEN).digest("hex") : null,
  };

  await prisma.workflow.upsert({ where: { id }, update: fields, create: { id, ...fields } });
}

/**
 * ENG-6596: a Feedback Dataset the seed workspace uses, with charts and dashboards on it, so the chart
 * and dashboard operations answer from real rows instead of their documented 403. The backfill the job
 * runs after seeding projects the dataset assignment into SpiceDB, which is what lets the seed API key
 * reach the dataset. Every mutating operation gets its own victim, as with surveys.
 *
 * The preview, data and field-values operations run a Cube query; the job starts Cube
 * (scripts/start-cube-ci.sh) and `seedContractFeedbackRecords` gives it rows for this dataset. All of them
 * answer `dashboards_plan_required` where the instance's license does not grant Dashboards.
 */
async function seedDashboards(organizationId: string): Promise<void> {
  await prisma.feedbackDirectory.upsert({
    where: { id: CONTRACT_IDS.DATASET },
    update: {},
    create: {
      id: CONTRACT_IDS.DATASET,
      name: "Contract fixture — dataset",
      organizationId,
      workspaces: { create: { workspaceId: SEED_IDS.WORKSPACE } },
    },
  });

  const countBySource = {
    type: "bar" as const,
    query: { measures: ["FeedbackRecords.count"], dimensions: ["FeedbackRecords.sourceType"] },
  };
  // The two types whose data carries a part of its own: `table` (ENG-8564) and `keyDrivers` (ENG-8565).
  const responseTable = {
    type: "response_table" as const,
    query: { columns: [{ id: "date", type: "field", field: "FeedbackRecords.collectedAt" }] } as object,
  };
  const keyDrivers = {
    type: "key_drivers" as const,
    query: { measures: ["FeedbackRecords.npsScore"], dimensions: ["FeedbackRecords.responseTopic"] },
  };
  const charts = [
    [CONTRACT_IDS.CHART_READ, "Contract fixture — chart read", countBySource],
    [CONTRACT_IDS.CHART_PATCH, "Contract fixture — chart patch", countBySource],
    [CONTRACT_IDS.CHART_DELETE, "Contract fixture — chart delete", countBySource],
    [CONTRACT_IDS.CHART_DUPLICATE, "Contract fixture — chart duplicate", countBySource],
    [CONTRACT_IDS.CHART_WIDGET_ADD, "Contract fixture — chart widget add", countBySource],
    [CONTRACT_IDS.CHART_REPOINT, "Contract fixture — chart repoint", countBySource],
    [CONTRACT_IDS.CHART_RESPONSE_TABLE, "Contract fixture — chart response table", responseTable],
    [CONTRACT_IDS.CHART_KEY_DRIVERS, "Contract fixture — chart key drivers", keyDrivers],
  ] as const;
  for (const [id, name, content] of charts) {
    const fields = {
      name,
      ...content,
      config: {},
      workspaceId: SEED_IDS.WORKSPACE,
      feedbackDirectoryId: CONTRACT_IDS.DATASET,
      createdBy: SEED_IDS.USER_ADMIN,
    };
    await prisma.chart.upsert({ where: { id }, update: fields, create: { id, ...fields } });
  }

  // Each dashboard: its id, name, pages (the first holds the widgets) and widgets.
  const dashboards: [string, string, string[], [string, string][]][] = [
    [
      CONTRACT_IDS.DASHBOARD_READ,
      "Contract fixture — dashboard read",
      [CONTRACT_IDS.PAGE_READ],
      [
        [CONTRACT_IDS.WIDGET_READ, CONTRACT_IDS.CHART_READ],
        [CONTRACT_IDS.WIDGET_KEY_DRIVERS, CONTRACT_IDS.CHART_KEY_DRIVERS],
      ],
    ],
    [CONTRACT_IDS.DASHBOARD_RENAME, "Contract fixture — dashboard rename", [CONTRACT_IDS.PAGE_RENAME], []],
    [
      CONTRACT_IDS.DASHBOARD_DELETE,
      "Contract fixture — dashboard delete",
      [CONTRACT_IDS.PAGE_DELETE_DASHBOARD],
      [],
    ],
    [
      CONTRACT_IDS.DASHBOARD_DUPLICATE,
      "Contract fixture — dashboard duplicate",
      [CONTRACT_IDS.PAGE_DUPLICATE],
      [],
    ],
    [
      CONTRACT_IDS.DASHBOARD_REPLACE,
      "Contract fixture — dashboard replace",
      [CONTRACT_IDS.PAGE_REPLACE],
      [[CONTRACT_IDS.WIDGET_REPLACE, CONTRACT_IDS.CHART_READ]],
    ],
    [
      CONTRACT_IDS.DASHBOARD_WIDGETS,
      "Contract fixture — dashboard widgets",
      [CONTRACT_IDS.PAGE_WIDGETS],
      [
        [CONTRACT_IDS.WIDGET_PATCH, CONTRACT_IDS.CHART_READ],
        [CONTRACT_IDS.WIDGET_DELETE, CONTRACT_IDS.CHART_PATCH],
      ],
    ],
    [
      CONTRACT_IDS.DASHBOARD_PAGES,
      "Contract fixture — dashboard pages",
      [CONTRACT_IDS.PAGE_KEEP, CONTRACT_IDS.PAGE_PATCH, CONTRACT_IDS.PAGE_REMOVE],
      [],
    ],
  ];
  for (const [id, name, pageIds, widgets] of dashboards) {
    // Re-seeding resets the pages and widgets too, so a second run starts from the same layout as the first.
    await prisma.dashboardWidget.deleteMany({ where: { dashboardId: id } });
    await prisma.dashboardPage.deleteMany({ where: { dashboardId: id } });
    const fields = {
      name,
      workspaceId: SEED_IDS.WORKSPACE,
      createdBy: SEED_IDS.USER_ADMIN,
      updatedAt: CONTRACT_FIXTURE_UPDATED_AT,
      // The read dashboard carries a locked filter, with values, so GET /dashboards/{id} serialises a
      // non-empty `filters` and its chart data and value lists read through it. A locked filter is never
      // what a value list's `filterId` names — that is one of the request's own `filter[<id>]`, set in
      // `listDashboardFilterValuesV3` below.
      filters:
        id === CONTRACT_IDS.DASHBOARD_READ
          ? [
              {
                id: CONTRACT_IDS.DASHBOARD_LOCKED_FILTER,
                field: "FeedbackRecords.sourceType",
                operator: "equals",
                label: "Source type",
                values: ["survey"],
              },
            ]
          : [],
    };
    await prisma.dashboard.upsert({ where: { id }, update: fields, create: { id, ...fields } });
    for (const [order, pageId] of pageIds.entries()) {
      await prisma.dashboardPage.create({
        data: { id: pageId, dashboardId: id, name: order === 0 ? "Overview" : `Page ${order + 1}`, order },
      });
    }
    for (const [order, [widgetId, chartId]] of widgets.entries()) {
      await prisma.dashboardWidget.create({
        data: {
          id: widgetId,
          dashboardId: id,
          pageId: pageIds[0],
          kind: "chart",
          chartId,
          layout: { x: order * 4, y: 0, w: 4, h: 4 },
          order,
        },
      });
    }
    // Adding the widgets moved nothing, but pin it again so the replace precondition below holds.
    await prisma.dashboard.update({ where: { id }, data: { updatedAt: CONTRACT_FIXTURE_UPDATED_AT } });
  }
}

const NO_THEME_OVERRIDES = {
  customStyles: false,
  backgroundColor: null,
  textColor: null,
  borderColor: null,
  fontWeight: null,
  fontSize: { desktop: null, phone: null },
  paddingX: { desktop: null, phone: null },
  paddingY: { desktop: null, phone: null },
};

/**
 * One creative per mutating operation, for the reason this file's header gives (ENG-3993). The read
 * fixture is a published feedback button opening the read survey, with a second language, so the list and
 * the detail read validate a populated `destination` and `languages`; the others are the cheapest shape
 * their operation answers 200 for. Content and styling are the stored JSON, which is the API's own shape.
 */
async function seedCreative(
  id: string,
  {
    name,
    type,
    status,
    archived = false,
    surveyId = null,
    linkUrl = null,
    popupId = null,
    brandKitId = null,
    bannerButton = false,
  }: {
    name: string;
    type: "feedbackButton" | "banner" | "popup";
    status: "draft" | "inProgress";
    archived?: boolean;
    surveyId?: string | null;
    linkUrl?: string | null;
    /** The Pop-up a feedback button or banner opens. */
    popupId?: string | null;
    /** A Pop-up's kit (its own column, not in the styling JSON). */
    brandKitId?: string | null;
    /** A banner with a button, which a Destination needs. */
    bannerButton?: boolean;
  }
): Promise<void> {
  const popupFields = {
    content: {
      accessibleName: null,
      sections: [
        {
          id: "section-1",
          background: { type: "color", color: { light: "#ffffff", dark: null } },
          contentPosition: "middle",
          contentBackground: null,
          items: [
            {
              id: "headline-1",
              type: "headline",
              text: { "en-US": "Join our beta", "de-DE": "Beta testen" },
            },
            { id: "button-1", type: "button", label: { "en-US": "Sign up", "de-DE": "Anmelden" } },
          ],
        },
      ],
    },
    styling: {
      width: 480,
      overlay: "dark",
      overlayColor: null,
      overlayOpacity: null,
      closeOnClickOutside: true,
      theme: {
        customStyles: false,
        backgroundColor: null,
        textColor: null,
        borderColor: null,
        borderRadius: null,
        padding: { desktop: null, phone: null },
      },
    },
    delaySeconds: 5,
  };
  const fieldsByType = {
    popup: popupFields,
    feedbackButton: {
      content: { label: { "en-US": "Feedback", "de-DE": "Feedback geben" }, icon: "messageSquare" },
      styling: {
        position: { desktop: { edge: "right", offset: 50 }, phone: null },
        theme: { ...NO_THEME_OVERRIDES, borderRadius: null },
      },
    },
    banner: {
      content: {
        message: {
          "en-US": [{ text: "Contract fixture notice. " }, { text: "Details", href: "/details" }],
        },
        button: bannerButton ? { label: { "en-US": "Open" } } : null,
        dismissible: true,
        accessibleName: null,
      },
      styling: {
        position: { desktop: { placement: "top", layout: "inPage" }, phone: null },
        theme: NO_THEME_OVERRIDES,
      },
    },
  };
  const fields = fieldsByType[type];
  const data = {
    name,
    type,
    status,
    publishedAt: status === "draft" ? null : CONTRACT_FIXTURE_UPDATED_AT,
    archivedAt: archived ? CONTRACT_FIXTURE_UPDATED_AT : null,
    workspaceId: SEED_IDS.WORKSPACE,
    surveyId,
    linkUrl,
    popupId,
    brandKitId,
    ...fields,
  };
  await prisma.creative.upsert({ where: { id }, update: data, create: { id, ...data } });

  const languages = await prisma.language.findMany({
    where: { workspaceId: SEED_IDS.WORKSPACE, code: { in: ["en-US", "de-DE"] } },
    select: { id: true, code: true },
  });
  for (const language of languages) {
    if (type === "banner" && language.code !== "en-US") continue;
    const isDefault = language.code === "en-US";
    await prisma.creativeLanguage.upsert({
      where: { languageId_creativeId: { languageId: language.id, creativeId: id } },
      update: { default: isDefault, enabled: true },
      create: { languageId: language.id, creativeId: id, default: isDefault, enabled: true },
    });
  }
}

/**
 * The token's encrypted copy, in the format `symmetricEncrypt` in apps/web/lib/crypto.ts writes (AES-256-GCM,
 * `iv:ciphertext:tag` in hex, the key read as latin1 when it is 32 characters and as hex otherwise). This
 * package can't import the app's crypto module, and unlike the Webhook fixture (hash only) an invite and a
 * preview link need the copy: reads by the seed key return the link, so a missing copy would answer 500.
 */
function encryptLikeTheApp(text: string): string {
  const key = process.env.ENCRYPTION_KEY;
  if (!key)
    throw new Error(
      "ENCRYPTION_KEY is not set; the invite and preview link fixtures need it to store their links."
    );
  const iv = randomBytes(16);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, key.length === 32 ? "latin1" : "hex"), iv);
  const ciphered = cipher.update(text, "utf8", "hex") + cipher.final("hex");
  return `${iv.toString("hex")}:${ciphered}:${cipher.getAuthTag().toString("hex")}`;
}

/** The stored forms of a link token of the shape the app issues (22 letters and digits), fixed per id. */
function storedLinkToken(id: string): { tokenHash: string; tokenEncrypted: string } {
  const token = `ct${id.slice(-20)}`
    .replaceAll(/[^0-9A-Za-z]/g, "0")
    .padEnd(22, "0")
    .slice(0, 22);
  return {
    tokenHash: createHash("sha256").update(token).digest("hex"),
    tokenEncrypted: encryptLikeTheApp(token),
  };
}

/** A survey's preview link, turned on, so the read returns an address and the writes have one to change. */
async function seedPreviewLink(surveyId: string): Promise<void> {
  const fields = { enabled: true, ...storedLinkToken(surveyId) };
  await prisma.surveyPreviewLink.upsert({
    where: { surveyId },
    update: fields,
    create: { surveyId, ...fields },
  });
}

/**
 * One survey invite on the read survey, with a token of the shape the app issues.
 * The timestamps say which status it reads; a completed invite gets the response its link created.
 */
async function seedInvite(
  id: string,
  timestamps: { openedAt?: Date; startedAt?: Date; completedAt?: Date; revokedAt?: Date } = {}
): Promise<void> {
  const fields = {
    surveyId: CONTRACT_IDS.SURVEY_READ,
    workspaceId: SEED_IDS.WORKSPACE,
    ...storedLinkToken(id),
    embeddedData: {},
    externalReference: `contract-${id}`,
    source: "api" as const,
    openedAt: timestamps.openedAt ?? null,
    startedAt: timestamps.startedAt ?? null,
    completedAt: timestamps.completedAt ?? null,
    revokedAt: timestamps.revokedAt ?? null,
  };
  await prisma.surveyInvite.upsert({ where: { id }, update: fields, create: { id, ...fields } });
}

async function seedInvites(): Promise<void> {
  const at = new Date("2026-04-21T10:00:00.000Z");
  for (const id of [
    CONTRACT_IDS.INVITE_READ,
    CONTRACT_IDS.INVITE_UPDATE,
    CONTRACT_IDS.INVITE_REVOKE,
    CONTRACT_IDS.INVITE_DELETE,
  ]) {
    await seedInvite(id);
  }
  await seedInvite(CONTRACT_IDS.INVITE_OPENED, { openedAt: at });
  await seedInvite(CONTRACT_IDS.INVITE_COMPLETED, { openedAt: at, startedAt: at, completedAt: at });
  await seedInvite(CONTRACT_IDS.INVITE_REVOKED, { revokedAt: at });
  await prisma.response.upsert({
    where: { id: CONTRACT_IDS.RESPONSE_INVITE_COMPLETED },
    update: { inviteId: CONTRACT_IDS.INVITE_COMPLETED },
    create: {
      id: CONTRACT_IDS.RESPONSE_INVITE_COMPLETED,
      surveyId: CONTRACT_IDS.SURVEY_READ,
      inviteId: CONTRACT_IDS.INVITE_COMPLETED,
      finished: true,
      data: {},
    },
  });
}

async function seedDistributions(): Promise<void> {
  const fixtures = [
    [CONTRACT_IDS.DISTRIBUTION_READ, "active"],
    [CONTRACT_IDS.DISTRIBUTION_PATCH, "draft"],
    [CONTRACT_IDS.DISTRIBUTION_DELETE, "draft"],
    [CONTRACT_IDS.DISTRIBUTION_PUBLISH, "draft"],
    [CONTRACT_IDS.DISTRIBUTION_PAUSE, "active"],
    [CONTRACT_IDS.DISTRIBUTION_RESUME, "paused"],
    [CONTRACT_IDS.DISTRIBUTION_ARCHIVE, "active"],
    [CONTRACT_IDS.DISTRIBUTION_UNARCHIVE, "archived"],
  ] as const;
  for (const [id, status] of fixtures) {
    const fields = {
      name: `Contract fixture — ${status} Link`,
      type: "link" as const,
      status,
      surveyId: CONTRACT_IDS.SURVEY_READ,
      workspaceId: SEED_IDS.WORKSPACE,
    };
    await prisma.distribution.upsert({ where: { id }, update: fields, create: { id, ...fields } });
  }
}

async function main(): Promise<void> {
  const outPath = getOutPath();

  const workspace = await prisma.workspace.findUnique({ where: { id: SEED_IDS.WORKSPACE } });
  if (!workspace) {
    throw new Error(`Workspace ${SEED_IDS.WORKSPACE} is missing — run \`db:seed\` before this script.`);
  }
  // `db:seed` links the workspace to a contact directory of its own; the contact directory operations
  // read it, and every contacts fixture below lands in it.
  const contactDirectoryId = workspace.contactDirectoryId;
  if (!contactDirectoryId) {
    throw new Error(
      `Workspace ${SEED_IDS.WORKSPACE} has no contact directory — re-run \`db:seed\` before this script.`
    );
  }

  await seedSurvey(CONTRACT_IDS.SURVEY_READ, "Contract fixture — read", false, 1, undefined, [
    READ_SURVEY_FORM,
  ]);
  await seedSurveyLanguages(CONTRACT_IDS.SURVEY_READ, READ_SURVEY_LANGUAGES);
  await seedResponse(CONTRACT_IDS.RESPONSE_READ, CONTRACT_IDS.SURVEY_READ);
  // Its own response, so marking and restoring cannot change what the read operations return.
  await seedResponse(CONTRACT_IDS.RESPONSE_OUTCOME, CONTRACT_IDS.SURVEY_READ);
  await seedCustomCss(CONTRACT_IDS.SURVEY_READ);
  await seedEmbeddedData(CONTRACT_IDS.SURVEY_READ);
  await seedSurvey(CONTRACT_IDS.SURVEY_PATCH, "Contract fixture — patch", false);
  await seedSurvey(CONTRACT_IDS.SURVEY_DELETE, "Contract fixture — delete", false);
  await seedSurvey(CONTRACT_IDS.SURVEY_ARCHIVE, "Contract fixture — archive", false);
  await seedSurvey(
    CONTRACT_IDS.SURVEY_BLOCKS_EDIT,
    "Contract fixture — block edit",
    false,
    BLOCK_EDIT_EXAMPLE_BLOCKS.length,
    BLOCK_EDIT_EXAMPLE_BLOCKS
  );
  await seedSurvey(CONTRACT_IDS.SURVEY_BLOCKS_ORDER, "Contract fixture — block order", false, 2);
  // Restore only has something to do on an already-archived survey.
  await seedSurvey(CONTRACT_IDS.SURVEY_RESTORE, "Contract fixture — restore", true);
  // ENG-3282: one workspace-visible and one restricted survey, both owned by the seed admin, so the
  // visibility operations and the list's visibility fields have real rows in both states.
  await seedSurvey(CONTRACT_IDS.SURVEY_VISIBILITY, "Contract fixture — visibility", false);
  await seedSurvey(CONTRACT_IDS.SURVEY_VISIBILITY_PRIVATE, "Contract fixture — restricted", false);
  await Promise.all(
    (
      [
        [CONTRACT_IDS.SURVEY_VISIBILITY, "workspace"],
        [CONTRACT_IDS.SURVEY_VISIBILITY_PRIVATE, "restricted"],
      ] as const
    ).map(([id, visibility]) =>
      prisma.survey.update({
        where: { id },
        data: { ownerId: SEED_IDS.USER_ADMIN, visibility, updatedAt: CONTRACT_FIXTURE_UPDATED_AT },
      })
    )
  );

  await seedWorkflow(CONTRACT_IDS.WORKFLOW_PATCH, "Contract fixture — patch", "draft");
  await seedWorkflow(CONTRACT_IDS.WORKFLOW_DELETE, "Contract fixture — delete", "draft");
  await seedWorkflow(CONTRACT_IDS.WORKFLOW_DUPLICATE, "Contract fixture — duplicate", "draft");
  // `enable` only accepts draft/disabled rows; `disable` and `archive` need a live one.
  await seedWorkflow(CONTRACT_IDS.WORKFLOW_ENABLE, "Contract fixture — enable", "draft");
  await seedWorkflow(CONTRACT_IDS.WORKFLOW_DISABLE, "Contract fixture — disable", "enabled");
  await seedWorkflow(CONTRACT_IDS.WORKFLOW_ARCHIVE, "Contract fixture — archive", "enabled");
  await seedWorkflow(CONTRACT_IDS.WORKFLOW_UNARCHIVE, "Contract fixture — unarchive", "archived");
  // `test` is a dry run, but it resolves the trigger and the recipient allowlist for real, so it needs
  // a definition whose recipient is a workspace member — which the base seed's demo workflows are not.
  await seedWorkflow(CONTRACT_IDS.WORKFLOW_TEST, "Contract fixture — test", "draft");
  // Webhook trigger (ENG-7177): an enabled one the public Secret URL can start runs on, one to regenerate,
  // and a draft for the Sample payload.
  await seedWorkflow(CONTRACT_IDS.WORKFLOW_WEBHOOK, "Contract fixture — webhook", "enabled", "webhook");
  await seedWorkflow(
    CONTRACT_IDS.WORKFLOW_WEBHOOK_REGENERATE,
    "Contract fixture — webhook regenerate",
    "draft",
    "webhook"
  );
  await seedWorkflow(
    CONTRACT_IDS.WORKFLOW_WEBHOOK_SAMPLE,
    "Contract fixture — webhook sample",
    "draft",
    "webhook"
  );
  // Test run (ENG-7181): a Webhook draft with a Sample payload, so a call without a body gets past the
  // documented "no test payload" 422 to its 201. The run sends nothing (fake effects).
  await seedWorkflow(CONTRACT_IDS.WORKFLOW_TEST_RUN, "Contract fixture — test run", "draft", "webhook");
  const testRunSample = { workflowId: CONTRACT_IDS.WORKFLOW_TEST_RUN, source: "trigger" };
  await prisma.workflowSample.upsert({
    where: { workflowId_source: testRunSample },
    update: { sample: { order: { id: 1 } } },
    create: { ...testRunSample, workspaceId: SEED_IDS.WORKSPACE, sample: { order: { id: 1 } } },
  });

  // An empty collection response satisfies the list schema without ever validating an item, so the
  // read fixtures below exist to put at least one row in front of every list endpoint.
  await prisma.actionClass.upsert({
    where: { id: CONTRACT_IDS.ACTION_CLASS_READ },
    update: {},
    create: {
      id: CONTRACT_IDS.ACTION_CLASS_READ,
      name: "Contract fixture — action class",
      description: "Disposable fixture for the v3 API contract tests.",
      type: "code",
      key: "contract-fixture-action",
      workspaceId: SEED_IDS.WORKSPACE,
    },
  });

  await seedContactsAndSegment();
  await seedContactWrites(contactDirectoryId);
  await seedSegmentWrites(contactDirectoryId);
  await seedAttributeKeyWrites(contactDirectoryId);
  await seedContactDirectoryWrites();
  await seedPatchSurveyTargeting();
  await seedDashboards(workspace.organizationId);
  // The read kit is the seed workspace's default kit (`read.brandKitId`); the seed key has no Access
  // Control grant, so the kit operations answer their documented 403 on real kits.
  const readBrandKitId = await seedContractBrandKits(prisma, {
    organizationId: workspace.organizationId,
    workspaceId: SEED_IDS.WORKSPACE,
    kits: [
      { id: CONTRACT_IDS.BRAND_KIT_PATCH, name: "Contract fixture — brand kit patch" },
      { id: CONTRACT_IDS.BRAND_KIT_DELETE, name: "Contract fixture — brand kit delete" },
    ],
  });
  await seedContractFeedbackRecords(prisma, CONTRACT_IDS.DATASET);

  // After the read survey's languages, which seed the workspace's en-US and de-DE. The read creative opens
  // the read survey, which `read.surveyId` also points the list's `surveyId` filter at.
  await seedCreative(CONTRACT_IDS.CREATIVE_READ, {
    name: "Contract fixture — read",
    type: "feedbackButton",
    status: "inProgress",
    surveyId: CONTRACT_IDS.SURVEY_READ,
  });
  // Counts for today (UTC), inside the stats operation's default range, so its response carries days,
  // pages and devices with numbers rather than only zeros.
  const today = new Date(new Date().toISOString().slice(0, 10));
  await prisma.creativeDailyStat.upsert({
    where: {
      creativeId_date_deviceType: {
        creativeId: CONTRACT_IDS.CREATIVE_READ,
        date: today,
        deviceType: "phone",
      },
    },
    update: {},
    create: {
      creativeId: CONTRACT_IDS.CREATIVE_READ,
      date: today,
      deviceType: "phone",
      impressions: 40,
      clicks: 2,
    },
  });
  await prisma.creativeDailyPageStat.upsert({
    where: {
      creativeId_date_page: {
        creativeId: CONTRACT_IDS.CREATIVE_READ,
        date: today,
        page: "example.com/pricing",
      },
    },
    update: {},
    create: {
      creativeId: CONTRACT_IDS.CREATIVE_READ,
      date: today,
      page: "example.com/pricing",
      impressions: 40,
      clicks: 2,
    },
  });
  // A notice-only banner: the patch examples (pause, reschedule) answer 200 without a Destination.
  await seedCreative(CONTRACT_IDS.CREATIVE_PATCH, {
    name: "Contract fixture — patch",
    type: "banner",
    status: "draft",
  });
  await seedCreative(CONTRACT_IDS.CREATIVE_DELETE, {
    name: "Contract fixture — delete",
    type: "feedbackButton",
    status: "draft",
    linkUrl: "https://example.com/feedback",
  });
  await seedCreative(CONTRACT_IDS.CREATIVE_ARCHIVE, {
    name: "Contract fixture — archive",
    type: "feedbackButton",
    status: "inProgress",
    linkUrl: "https://example.com/feedback",
  });
  // Restore only has something to do on an archived creative.
  await seedCreative(CONTRACT_IDS.CREATIVE_RESTORE, {
    name: "Contract fixture — restore",
    type: "feedbackButton",
    status: "inProgress",
    archived: true,
    linkUrl: "https://example.com/feedback",
  });
  await seedCreative(CONTRACT_IDS.CREATIVE_DUPLICATE, {
    name: "Contract fixture — duplicate",
    type: "banner",
    status: "inProgress",
  });
  // A survey of its own for `POST /api/v3/creatives/pause`, so pausing it never touches the read creative.
  await seedSurvey(CONTRACT_IDS.SURVEY_PAUSE_CREATIVES, "Contract fixture — pause creatives", false);
  await seedCreative(CONTRACT_IDS.CREATIVE_PAUSE, {
    name: "Contract fixture — pause",
    type: "feedbackButton",
    status: "inProgress",
    surveyId: CONTRACT_IDS.SURVEY_PAUSE_CREATIVES,
  });

  // A published Pop-up with a Button and the banner that opens it, so the list and the detail reads
  // validate `PopupCreative` and a Pop-up Destination. Neither is a mutation fixture: deleting the Pop-up
  // would answer 409 while the banner opens it.
  await seedCreative(CONTRACT_IDS.CREATIVE_POPUP, {
    name: "Contract fixture — pop-up",
    type: "popup",
    status: "inProgress",
    linkUrl: "https://example.com/beta",
    brandKitId: readBrandKitId,
  });
  await seedCreative(CONTRACT_IDS.CREATIVE_POPUP_OPENER, {
    name: "Contract fixture — opens the pop-up",
    type: "banner",
    status: "inProgress",
    bannerButton: true,
    popupId: CONTRACT_IDS.CREATIVE_POPUP,
  });

  await seedInvites();
  await seedDistributions();
  // The read survey's Survey link, which its `distribution_survey_link` trigger made: every invite belongs
  // to a Link (ADR 0116), and the seeded ones got this one from the `survey_invite_status` trigger.
  const readSurveyLink = await prisma.distribution.findFirstOrThrow({
    where: { surveyId: CONTRACT_IDS.SURVEY_READ, isSurveyLink: true },
    select: { id: true },
  });

  await seedPreviewLink(CONTRACT_IDS.SURVEY_READ);
  await seedSurvey(CONTRACT_IDS.SURVEY_PREVIEW_LINK, "Contract fixture — preview link", false);
  await seedPreviewLink(CONTRACT_IDS.SURVEY_PREVIEW_LINK);

  // No tag fixtures: tags are managed through the session-only `/api/internal/tags` routes, which the
  // v3 spec does not document and the contract run never calls (ENG-2533).

  const workflowRun = await prisma.workflowRun.findFirst({
    where: { workspaceId: SEED_IDS.WORKSPACE },
    select: { id: true },
    orderBy: { createdAt: "desc" },
  });

  /**
   * Consumed by docs/api-v3-reference/contract-tests/hooks.py. `read` is keyed by parameter name and
   * applies to any operation without a more specific entry; `operations` is keyed by operationId and
   * wins over it. Anything absent from both keeps its generated value and gets the documented 403.
   */
  const fixtures = {
    workspaceId: SEED_IDS.WORKSPACE,
    read: {
      surveyId: CONTRACT_IDS.SURVEY_READ,
      workflowId: SEED_IDS.WORKFLOW_RESPONSE_FOLLOW_UP,
      creativeId: CONTRACT_IDS.CREATIVE_READ,
      inviteId: CONTRACT_IDS.INVITE_READ,
      distributionId: CONTRACT_IDS.DISTRIBUTION_READ,
      ...(workflowRun ? { runId: workflowRun.id } : {}),
      datasetId: CONTRACT_IDS.DATASET,
      chartId: CONTRACT_IDS.CHART_READ,
      dashboardId: CONTRACT_IDS.DASHBOARD_READ,
      widgetId: CONTRACT_IDS.WIDGET_READ,
      filterId: CONTRACT_IDS.DASHBOARD_FILTER,
      // The Member attribute operations (ENG-7473) run against the seed organization. The seed key has no
      // Access Control grant (seed.ts), so they are checked against their documented 403 on a real
      // organization rather than a generated id.
      organizationId: SEED_IDS.ORGANIZATION,
      // The seed workspace's directory. The seed key holds Contact directories read (seed.ts), so the
      // contact directory reads are checked against a real directory, not only their documented 403;
      // its manage on the seed workspace reaches the directory's contents (contacts, attribute keys
      // and values, segments), which follow workspace access (ADR 0096).
      contactDirectoryId,
      contactId: CONTRACT_IDS.CONTACT_READ,
      segmentId: CONTRACT_IDS.SEGMENT_READ,
      contactAttributeKeyId: CONTRACT_IDS.ATTRIBUTE_KEY_PLAN,
      // Brand kits (ENG-7670): the seed workspace's default kit, so a workspace or survey write naming it
      // changes nothing and answers 200; the kit operations answer the seed key's documented 403.
      brandKitId: readBrandKitId,
      defaultBrandKitId: readBrandKitId,
    },
    operations: {
      getResponseV3: { path: { responseId: CONTRACT_IDS.RESPONSE_READ } },
      // `filterId` (the read default above) must name one of the request's own `filter[<id>]`, or every
      // call is the documented 422. The hook replaces `filter` whenever the case carries it, as every
      // case built from the spec's example does.
      listDashboardFilterValuesV3: {
        query: { filter: { [CONTRACT_IDS.DASHBOARD_FILTER]: "equals:FeedbackRecords.sourceType" } },
      },
      // Real data, so the 200 `{ updated }` body is checked and not only the empty scope-filtered one.
      // The call is idempotent, so the generated `lowQuality` / `null` alternate without drifting.
      batchSetResponsesOutcomeV3: { body: { ids: [CONTRACT_IDS.RESPONSE_OUTCOME] } },
      // An app survey on a shared segment (seedPatchSurveyTargeting); `segmentId` points the
      // `targetSavedSegment` example at another shared segment of the workspace's directory.
      patchSurveyV3: {
        path: { surveyId: CONTRACT_IDS.SURVEY_PATCH },
        body: { segmentId: CONTRACT_IDS.SEGMENT_ATTACH },
      },
      deleteSurveyV3: { path: { surveyId: CONTRACT_IDS.SURVEY_DELETE } },
      archiveSurveyV3: { path: { surveyId: CONTRACT_IDS.SURVEY_ARCHIVE } },
      // No `id`/`blockId` override on purpose — the survey is seeded with the example's own ids (see
      // BLOCK_EDIT_EXAMPLE_BLOCKS), because the hook rewrites `id` at every depth and would turn the
      // example's element id into the block id.
      editSurveyBlocksV3: {
        path: { surveyId: CONTRACT_IDS.SURVEY_BLOCKS_EDIT },
        body: {
          expectedUpdatedAt: CONTRACT_FIXTURE_UPDATED_AT.toISOString(),
        },
      },
      // The order must be a permutation of the seeded survey's own block ids, so it cannot be
      // generated — without this the operation only ever exercises its documented 422. And without the
      // pinned `expectedUpdatedAt`, the example's fixed timestamp makes every call a 409.
      setSurveyBlockOrderV3: {
        path: { surveyId: CONTRACT_IDS.SURVEY_BLOCKS_ORDER },
        body: {
          order: [`${CONTRACT_IDS.SURVEY_BLOCKS_ORDER}block`, `${CONTRACT_IDS.SURVEY_BLOCKS_ORDER}block2`],
          expectedUpdatedAt: CONTRACT_FIXTURE_UPDATED_AT.toISOString(),
        },
      },
      restoreSurveyV3: { path: { surveyId: CONTRACT_IDS.SURVEY_RESTORE } },
      // Their own survey, so turning the link off cannot change what the read operation returns.
      updateSurveyPreviewLinkV3: { path: { surveyId: CONTRACT_IDS.SURVEY_PREVIEW_LINK } },
      resetSurveyPreviewLinkV3: { path: { surveyId: CONTRACT_IDS.SURVEY_PREVIEW_LINK } },
      // API keys never manage visibility (K-4), and this harness authenticates with one, so both
      // operations are checked against their documented 403 — on a real, readable survey, not an
      // unknown id, which is the same body by design.
      getSurveyVisibilityV3: { path: { surveyId: CONTRACT_IDS.SURVEY_VISIBILITY } },
      changeSurveyVisibilityV3: { path: { surveyId: CONTRACT_IDS.SURVEY_VISIBILITY } },
      patchWorkflowV3: { path: { workflowId: CONTRACT_IDS.WORKFLOW_PATCH } },
      deleteWorkflowV3: { path: { workflowId: CONTRACT_IDS.WORKFLOW_DELETE } },
      duplicateWorkflowV3: { path: { workflowId: CONTRACT_IDS.WORKFLOW_DUPLICATE } },
      enableWorkflowV3: { path: { workflowId: CONTRACT_IDS.WORKFLOW_ENABLE } },
      disableWorkflowV3: { path: { workflowId: CONTRACT_IDS.WORKFLOW_DISABLE } },
      archiveWorkflowV3: { path: { workflowId: CONTRACT_IDS.WORKFLOW_ARCHIVE } },
      unarchiveWorkflowV3: { path: { workflowId: CONTRACT_IDS.WORKFLOW_UNARCHIVE } },
      testWorkflowV3: { path: { workflowId: CONTRACT_IDS.WORKFLOW_TEST } },
      getWorkflowWebhookV3: { path: { workflowId: CONTRACT_IDS.WORKFLOW_WEBHOOK } },
      regenerateWorkflowWebhookV3: { path: { workflowId: CONTRACT_IDS.WORKFLOW_WEBHOOK_REGENERATE } },
      setWorkflowSampleV3: { path: { workflowId: CONTRACT_IDS.WORKFLOW_WEBHOOK_SAMPLE } },
      createWorkflowTestRunV3: { path: { workflowId: CONTRACT_IDS.WORKFLOW_TEST_RUN } },
      // The public Secret URL: the fixture's real token, so the call gets past the identical 404 to
      // its 202 (or, without a licence granting workflows, its documented 403).
      callWorkflowWebhookV3: {
        path: { workflowId: CONTRACT_IDS.WORKFLOW_WEBHOOK, token: CONTRACT_WEBHOOK_TOKEN },
      },
      // `key` is required and must name an attribute of the workspace, or the operation only ever
      // exercises its documented 400.
      listContactAttributeValuesV3: { query: { key: CONTRACT_ATTRIBUTE_KEY } },
      // ENG-7746: the single-contact writes, each on its own contact (seedContactWrites). Only keys the
      // directory has, or every call is the documented 422; the patch pins the seeded `updatedAt`.
      createContactV3: {
        body: { attributes: { email: CONTRACT_CREATE_CONTACT_EMAIL, [CONTRACT_ATTRIBUTE_KEY]: "Starter" } },
      },
      patchContactV3: {
        path: { contactId: CONTRACT_IDS.CONTACT_PATCH },
        body: {
          attributes: { [CONTRACT_ATTRIBUTE_KEY]: "Team" },
          expectedUpdatedAt: CONTRACT_FIXTURE_UPDATED_AT.toISOString(),
        },
      },
      deleteContactV3: { path: { contactId: CONTRACT_IDS.CONTACT_DELETE } },
      // ENG-7746: the bulk upsert writes one contact by email and a key the directory has. Safe to rerun:
      // the first run creates the contact, every later run matches it and reports it `updated`.
      bulkUpsertContactsV3: {
        body: {
          contacts: [
            { attributes: { email: "contract-bulk@example.com", [CONTRACT_ATTRIBUTE_KEY]: "Starter" } },
          ],
        },
      },
      // ENG-7746: the single-segment writes, each on its own segment (seedSegmentWrites). The filters name
      // only the contract attribute key; the patch pins the seeded `updatedAt`.
      createSegmentV3: {
        body: {
          title: CONTRACT_CREATE_SEGMENT_TITLE,
          description: "Created by the v3 API contract tests.",
          filters: [
            {
              id: "clctsegcreatefilter00001",
              connector: null,
              resource: {
                id: "clctsegcreatefilterres01",
                root: { type: "attribute", contactAttributeKey: CONTRACT_ATTRIBUTE_KEY },
                qualifier: { operator: "equals" },
                value: "Starter",
              },
            },
          ],
        },
      },
      patchSegmentV3: {
        path: { segmentId: CONTRACT_IDS.SEGMENT_PATCH },
        body: {
          description: "Patched by the v3 API contract tests.",
          expectedUpdatedAt: CONTRACT_FIXTURE_UPDATED_AT.toISOString(),
        },
      },
      deleteSegmentV3: { path: { segmentId: CONTRACT_IDS.SEGMENT_DELETE } },
      // ENG-7746: the single attribute key writes, each on its own key (seedAttributeKeyWrites). The patch
      // pins the seeded `updatedAt`; the read uses the contract attribute key (the `read` defaults).
      createContactAttributeKeyV3: {
        body: { key: CONTRACT_CREATE_ATTRIBUTE_KEY, name: "Contract fixture — created key" },
      },
      patchContactAttributeKeyV3: {
        path: { contactAttributeKeyId: CONTRACT_IDS.ATTRIBUTE_KEY_PATCH },
        body: {
          description: "Patched by the v3 API contract tests.",
          expectedUpdatedAt: CONTRACT_FIXTURE_UPDATED_AT.toISOString(),
        },
      },
      deleteContactAttributeKeyV3: { path: { contactAttributeKeyId: CONTRACT_IDS.ATTRIBUTE_KEY_DELETE } },
      // ENG-7746: the contact directory writes, each on its own directory (seedContactDirectoryWrites).
      // The seed key holds Contact directories write (seed.ts). The create links no workspace: the seed
      // workspace already uses a directory, which would only ever be the documented 409.
      createContactDirectoryV3: {
        body: {
          organizationId: SEED_IDS.ORGANIZATION,
          name: CONTRACT_CREATE_CONTACT_DIRECTORY_NAME,
          workspaceIds: [],
        },
      },
      patchContactDirectoryV3: {
        path: { contactDirectoryId: CONTRACT_IDS.CONTACT_DIRECTORY_PATCH },
        body: {
          name: "Contract fixture — directory renamed",
          expectedUpdatedAt: CONTRACT_FIXTURE_UPDATED_AT.toISOString(),
        },
      },
      archiveContactDirectoryV3: { path: { contactDirectoryId: CONTRACT_IDS.CONTACT_DIRECTORY_ARCHIVE } },
      restoreContactDirectoryV3: { path: { contactDirectoryId: CONTRACT_IDS.CONTACT_DIRECTORY_RESTORE } },
      // Link and unlink (ENG-7746). The seed key manages only the seed workspace, so the link names the
      // directory it already uses (a link of a linked workspace changes nothing: the documented 200 with
      // the directory), and the unlink names a directory it never uses (the documented 204). Unlinking it
      // for real would take the contact operations' directory away mid-run.
      linkContactDirectoryWorkspaceV3: {
        path: { contactDirectoryId, workspaceId: SEED_IDS.WORKSPACE },
      },
      unlinkContactDirectoryWorkspaceV3: {
        path: { contactDirectoryId: CONTRACT_IDS.CONTACT_DIRECTORY_UNLINK, workspaceId: SEED_IDS.WORKSPACE },
      },
      // Charts and dashboards (ENG-6596). Layouts are pinned to free grid cells: a generated one is as
      // likely to overlap a seeded widget, which only ever exercises the documented 422.
      // A big number against an earlier period, so the 200 carries `comparison` (ENG-8562).
      previewChartV3: {
        body: {
          type: "big_number",
          query: { measures: ["FeedbackRecords.npsScore"] },
          config: { compareWith: "previousPeriod" },
          dateRange: "last 30 days",
        },
      },
      getChartDataV3: { path: { chartId: CONTRACT_IDS.CHART_RESPONSE_TABLE } },
      getDashboardChartDataV3: {
        path: { dashboardId: CONTRACT_IDS.DASHBOARD_READ, chartId: CONTRACT_IDS.CHART_KEY_DRIVERS },
      },
      updateChartV3: { path: { chartId: CONTRACT_IDS.CHART_PATCH } },
      deleteChartV3: { path: { chartId: CONTRACT_IDS.CHART_DELETE } },
      duplicateChartV3: {
        path: { chartId: CONTRACT_IDS.CHART_DUPLICATE },
        body: { dashboardId: CONTRACT_IDS.DASHBOARD_DUPLICATE, layout: { x: 0, y: 20, w: 4, h: 4 } },
      },
      renameDashboardV3: { path: { dashboardId: CONTRACT_IDS.DASHBOARD_RENAME } },
      deleteDashboardV3: { path: { dashboardId: CONTRACT_IDS.DASHBOARD_DELETE } },
      duplicateDashboardV3: { path: { dashboardId: CONTRACT_IDS.DASHBOARD_DUPLICATE } },
      // The whole dashboard, so the save answers its 200: the precondition is the pinned `updatedAt`,
      // and the widget list names the one widget the dashboard holds.
      replaceDashboardV3: {
        path: { dashboardId: CONTRACT_IDS.DASHBOARD_REPLACE },
        body: {
          name: "Contract fixture — dashboard replaced",
          expectedUpdatedAt: CONTRACT_FIXTURE_UPDATED_AT.toISOString(),
          openFilters: [
            {
              id: CONTRACT_IDS.OPEN_FILTER,
              field: "FeedbackRecords.sourceName",
              operator: "equals",
              label: "Source",
              values: [],
            },
          ],
          widgets: [{ widgetId: CONTRACT_IDS.WIDGET_REPLACE, layout: { x: 0, y: 0, w: 6, h: 4 }, order: 0 }],
        },
      },
      addDashboardWidgetV3: {
        path: { dashboardId: CONTRACT_IDS.DASHBOARD_WIDGETS },
        body: { chartId: CONTRACT_IDS.CHART_WIDGET_ADD, layout: { x: 0, y: 20, w: 4, h: 4 } },
      },
      updateDashboardWidgetV3: {
        path: { dashboardId: CONTRACT_IDS.DASHBOARD_WIDGETS, widgetId: CONTRACT_IDS.WIDGET_PATCH },
        body: { chartId: CONTRACT_IDS.CHART_REPOINT, layout: { x: 0, y: 30, w: 4, h: 4 } },
      },
      removeDashboardWidgetV3: {
        path: { dashboardId: CONTRACT_IDS.DASHBOARD_WIDGETS, widgetId: CONTRACT_IDS.WIDGET_DELETE },
      },
      // Pages (ENG-7480): a rename (an API key never sets a team limit), and the delete of a page that is
      // not the dashboard's last.
      createDashboardPageV3: {
        path: { dashboardId: CONTRACT_IDS.DASHBOARD_PAGES },
        body: { name: "Contract fixture — new page" },
      },
      updateDashboardPageV3: {
        path: { dashboardId: CONTRACT_IDS.DASHBOARD_PAGES, pageId: CONTRACT_IDS.PAGE_PATCH },
        body: { name: "Contract fixture — page renamed" },
      },
      deleteDashboardPageV3: {
        path: { dashboardId: CONTRACT_IDS.DASHBOARD_PAGES, pageId: CONTRACT_IDS.PAGE_REMOVE },
      },
      patchCreativeV3: { path: { creativeId: CONTRACT_IDS.CREATIVE_PATCH } },
      deleteCreativeV3: { path: { creativeId: CONTRACT_IDS.CREATIVE_DELETE } },
      archiveCreativeV3: { path: { creativeId: CONTRACT_IDS.CREATIVE_ARCHIVE } },
      restoreCreativeV3: { path: { creativeId: CONTRACT_IDS.CREATIVE_RESTORE } },
      duplicateCreativeV3: { path: { creativeId: CONTRACT_IDS.CREATIVE_DUPLICATE } },
      pauseCreativesV3: { body: { surveyId: CONTRACT_IDS.SURVEY_PAUSE_CREATIVES } },
      // Survey invites (ENG-7789), all on the read survey's Survey link. The create's rows carry no
      // reference and no Embedded Data, so every call makes an invite (201) whatever fields the read
      // survey declares.
      createSurveyInvitesV3: { body: { distributionId: readSurveyLink.id, invites: [{}] } },
      getSurveyInvitesV3: { query: { distributionId: readSurveyLink.id } },
      updateSurveyInviteV3: { path: { inviteId: CONTRACT_IDS.INVITE_UPDATE } },
      revokeSurveyInviteV3: { path: { inviteId: CONTRACT_IDS.INVITE_REVOKE } },
      deleteSurveyInviteV3: { path: { inviteId: CONTRACT_IDS.INVITE_DELETE } },
      // Distributions (ENG-8345), all on the read survey. The create's body names a plain Link, so every
      // call makes one (201) whatever settings the generator would pick.
      createSurveyDistributionV3: { body: { name: "Contract fixture — created", type: "link" } },
      updateSurveyDistributionV3: {
        path: { distributionId: CONTRACT_IDS.DISTRIBUTION_PATCH },
        body: { name: "Contract fixture — renamed" },
      },
      deleteSurveyDistributionV3: { path: { distributionId: CONTRACT_IDS.DISTRIBUTION_DELETE } },
      publishSurveyDistributionV3: { path: { distributionId: CONTRACT_IDS.DISTRIBUTION_PUBLISH } },
      pauseSurveyDistributionV3: { path: { distributionId: CONTRACT_IDS.DISTRIBUTION_PAUSE } },
      resumeSurveyDistributionV3: { path: { distributionId: CONTRACT_IDS.DISTRIBUTION_RESUME } },
      archiveSurveyDistributionV3: { path: { distributionId: CONTRACT_IDS.DISTRIBUTION_ARCHIVE } },
      unarchiveSurveyDistributionV3: { path: { distributionId: CONTRACT_IDS.DISTRIBUTION_UNARCHIVE } },
      patchBrandKitV3: { path: { brandKitId: CONTRACT_IDS.BRAND_KIT_PATCH } },
      deleteBrandKitV3: { path: { brandKitId: CONTRACT_IDS.BRAND_KIT_DELETE } },
    },
  };

  writeFileSync(outPath, `${JSON.stringify(fixtures, null, 2)}\n`);
  logger.info(`Seeded v3 contract fixtures and wrote the id map to ${outPath}.`);
}

main()
  .catch((error: unknown) => {
    logger.error(loggableError(error));
    process.exit(1);
  })
  .finally(() => {
    prisma.$disconnect().catch((error: unknown) => {
      logger.error(loggableError(error), "Error disconnecting prisma");
    });
  });
