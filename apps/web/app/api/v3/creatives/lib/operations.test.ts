import { assert, beforeEach, describe, expect, test, vi } from "vitest";
import { zCreativeResource, zCreativeStats, zPausedCreatives } from "@formbricks/api-v3-schemas";
import { StorageErrorCode } from "@formbricks/storage";
import { queueV3AuditLog, skipV3AuditLog } from "@/app/api/v3/lib/audit";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { readJson } from "@/app/api/v3/lib/test-utils";
import type { TV3AuditLog, TV3Authentication } from "@/app/api/v3/lib/types";
import { BrandKitNotUsableError } from "@/modules/brand-kits/lib/kit-errors";
import { assertBrandKitUsable } from "@/modules/brand-kits/lib/kit-use-check";
import { getCustomCssPlanAllowed } from "@/modules/custom-css/lib/access";
import { getCreativesAccess } from "@/modules/ee/creatives/lib/access";
import type { TCreativesAccess, TCreativesOperation } from "@/modules/ee/creatives/lib/access-rules";
import {
  type TCreativeRecord,
  type TCreativeWriteData,
  type TDestinationSurveyFacts,
  findCreativeRecord,
  findCreativeRecordsPage,
  insertCreativeRecord,
  lockDestinationSurvey,
  pauseSurveyCreativeRecords,
  replaceCreativeRecord,
} from "@/modules/ee/creatives/lib/repository";
import type {
  TCreativeDayDeviceCount,
  TCreativePageCount,
} from "@/modules/ee/creatives/lib/stats-repository";
import { getFileStreamForDownload } from "@/modules/storage/service";
import {
  archiveV3Creative,
  createV3Creative,
  deleteV3Creative,
  duplicateV3Creative,
  getV3Creative,
  getV3CreativeStats,
  listV3Creatives,
  patchV3Creative,
  pauseV3SurveyCreatives,
  restoreV3Creative,
} from "./operations";
import type { TV3CreateCreativeBody, TV3PatchCreativeBody } from "./schemas";
import { ZV3CreateCreativeBody, ZV3CreativeStatsQuery, ZV3PatchCreativeBody } from "./schemas";

/**
 * The v3 creative operations, which the API routes and the MCP tools both call. Storage is
 * replaced by an in-memory fake of the repository (the one boundary the rules talk to), so every
 * assertion is on what a caller sees: the status code and the resource or problem it gets back.
 */

vi.mock("server-only", () => ({}));
vi.mock("@/app/api/v3/lib/auth", async (importOriginal) => ({
  getV3SessionUserId: (await importOriginal<typeof import("@/app/api/v3/lib/auth")>()).getV3SessionUserId,
  getV3AuthorizationActor: (await importOriginal<typeof import("@/app/api/v3/lib/auth")>())
    .getV3AuthorizationActor,
  requireV3WorkspaceAccess: vi.fn(),
}));
vi.mock("@/modules/custom-css/lib/access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/custom-css/lib/access")>()),
  getCustomCssPlanAllowed: vi.fn(),
}));
vi.mock("@/modules/core/rate-limit/helpers", () => ({ applyRateLimit: vi.fn() }));
vi.mock("@/app/api/v3/lib/audit", () => ({ queueV3AuditLog: vi.fn(), skipV3AuditLog: vi.fn() }));
// The instance's licence (ENG-6602): `full` unless a test says otherwise.
vi.mock("@/modules/ee/creatives/lib/access", () => ({ getCreativesAccess: vi.fn() }));
const mockLog = vi.hoisted(() => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn() }));
vi.mock("@formbricks/logger", () => ({ logger: { withContext: vi.fn(() => mockLog) } }));

const WORKSPACE_ID = "clws1234567890123456789012";
const OTHER_WORKSPACE_ID = "clwo1234567890123456789012";
const ORGANIZATION_ID = "clor1234567890123456789012";
const USER_ID = "clus1234567890123456789012";
const APP_SURVEY_ID = "clsa1234567890123456789012";
const LINK_SURVEY_ID = "clsl1234567890123456789012";
const PAUSED_SURVEY_ID = "clsp1234567890123456789012";
const RESTRICTED_SURVEY_ID = "clsr1234567890123456789012";
const SINGLE_USE_SURVEY_ID = "clss1234567890123456789012";
const PIN_SURVEY_ID = "clsn1234567890123456789012";
const PENDING_SURVEY_ID = "clsv1234567890123456789012";
const FOREIGN_SURVEY_ID = "clsf1234567890123456789012";
const ACTION_CLASS_ID = "clac1234567890123456789012";
const OTHER_ACTION_CLASS_ID = "clad1234567890123456789012";
const UNKNOWN_ID = "clun1234567890123456789012";
const DEFAULT_KIT_ID = "clbk1234567890123456789012";
const OTHER_KIT_ID = "clbo1234567890123456789012";
const UNAVAILABLE_KIT_ID = "clbu1234567890123456789012";

type TWorkspaceSurvey = TDestinationSurveyFacts & { workspaceId: string };

const surveyFacts = (id: string, overrides: Partial<TWorkspaceSurvey> = {}): TWorkspaceSurvey => ({
  id,
  name: `Survey ${id.slice(0, 5)}`,
  type: "app",
  status: "inProgress",
  archivedAt: null,
  singleUse: { enabled: false, isEncrypted: true },
  pin: null,
  visibility: "workspace",
  visibilityVersion: 0,
  visibilityProjectedVersion: 0,
  workspaceId: WORKSPACE_ID,
  ...overrides,
});

const SURVEYS = new Map(
  [
    surveyFacts(APP_SURVEY_ID, { name: "Site feedback" }),
    surveyFacts(LINK_SURVEY_ID, { name: "Exit survey", type: "link" }),
    surveyFacts(PAUSED_SURVEY_ID, { status: "paused" }),
    surveyFacts(RESTRICTED_SURVEY_ID, { visibility: "restricted" }),
    surveyFacts(SINGLE_USE_SURVEY_ID, { type: "link", singleUse: { enabled: true, isEncrypted: true } }),
    surveyFacts(PIN_SURVEY_ID, { type: "link", pin: "1234" }),
    // A grant to the whole workspace not yet acknowledged by the graph still counts as Restricted.
    surveyFacts(PENDING_SURVEY_ID, { visibilityVersion: 2, visibilityProjectedVersion: 1 }),
    surveyFacts(FOREIGN_SURVEY_ID, { workspaceId: OTHER_WORKSPACE_ID }),
  ].map((survey) => [survey.id, survey])
);
const ACTION_CLASS_IDS = new Set([ACTION_CLASS_ID, OTHER_ACTION_CLASS_ID]);

type TStoredLanguage = TCreativeRecord["languages"][number];

// ---- An in-memory repository: the storage boundary the creative rules talk to. ----
const store = new Map<string, TCreativeRecord>();
let nextId = 0;

const toLanguages = (languages: NonNullable<TCreativeWriteData["languages"]>): TStoredLanguage[] =>
  languages.map(({ languageId, default: isDefault, enabled }) => ({
    default: isDefault,
    enabled,
    language: { code: languageId.replace("lang_", "") },
  }));

/** The opened Pop-up as the record's include reads it: its name and the facts of its derived status. */
const toPopupFacts = (popup: TCreativeRecord): NonNullable<TCreativeRecord["popup"]> => {
  const survey = popup.surveyId ? SURVEYS.get(popup.surveyId) : undefined;
  return {
    id: popup.id,
    name: popup.name,
    type: popup.type,
    status: popup.status,
    archivedAt: popup.archivedAt,
    startAt: popup.startAt,
    endAt: popup.endAt,
    content: popup.content,
    surveyId: popup.surveyId,
    linkUrl: popup.linkUrl,
    showOn: popup.showOn,
    survey: survey ? { status: survey.status, archivedAt: survey.archivedAt } : null,
    _count: { triggers: popup.triggers.length },
  };
};

const withRelations = (record: TCreativeRecord): TCreativeRecord => {
  const survey = record.surveyId ? SURVEYS.get(record.surveyId) : undefined;
  const popupRow = record.popupId ? store.get(record.popupId) : undefined;
  const popup = popupRow ? toPopupFacts(popupRow) : null;
  if (survey) {
    const { workspaceId: _workspaceId, ...facts } = survey;
    return { ...record, survey: facts, popup };
  }
  return { ...record, survey: null, popup };
};

function readStoredCreative(id: string, workspaceId: string) {
  const record = store.get(id);
  return Promise.resolve(record && record.workspaceId === workspaceId ? withRelations(record) : null);
}

vi.mock("@/modules/ee/creatives/lib/repository", () => ({
  findCreativeWorkspaceId: vi.fn((id: string) => Promise.resolve(store.get(id)?.workspaceId ?? null)),
  findCreativeRecord: vi.fn(readStoredCreative),
  // The fake has no locks: the row read "under the lock" is simply what is stored when the write runs.
  lockCreativeRecord: vi.fn((_tx: unknown, id: string, workspaceId: string) =>
    readStoredCreative(id, workspaceId)
  ),
  findCreativeRecordsPage: vi.fn(() => Promise.resolve([])),
  runInCreativeTransaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn({})),
  lockDestinationSurvey: vi.fn((_tx: unknown, surveyId: string, workspaceId: string) => {
    const survey = SURVEYS.get(surveyId);
    if (survey?.workspaceId !== workspaceId) return Promise.resolve(null);
    const { workspaceId: _workspaceId, ...facts } = survey;
    return Promise.resolve(facts);
  }),
  findWorkspaceActionClassIds: vi.fn((_tx: unknown, _workspaceId: string, ids: string[]) =>
    Promise.resolve(ids.filter((id) => ACTION_CLASS_IDS.has(id)))
  ),
  ensureCreativeLanguages: vi.fn(
    (_tx: unknown, _workspaceId: string, languages: { code: string; default: boolean; enabled: boolean }[]) =>
      Promise.resolve(
        languages.map(({ code, default: isDefault, enabled }) => ({
          languageId: `lang_${code}`,
          default: isDefault,
          enabled,
        }))
      )
  ),
  insertCreativeRecord: vi.fn(
    (
      _tx: unknown,
      input: {
        workspaceId: string;
        type: TCreativeRecord["type"];
        createdBy: string | null;
      } & Required<TCreativeWriteData>
    ) => {
      nextId += 1;
      const now = new Date();
      const record: TCreativeRecord = {
        ...input.row,
        showConditions: input.row.showConditions ?? null,
        id: `clcr${String(nextId).padStart(22, "0")}`,
        createdAt: now,
        updatedAt: now,
        type: input.type,
        workspaceId: input.workspaceId,
        createdBy: input.createdBy,
        creator: input.createdBy ? { name: "Jane Doe" } : null,
        triggers: input.actionClassIds.map((actionClassId) => ({ actionClassId })),
        languages: toLanguages(input.languages),
        survey: null,
        popup: null,
      };
      store.set(record.id, record);
      return Promise.resolve(withRelations(record));
    }
  ),
  replaceCreativeRecord: vi.fn((_tx: unknown, id: string, workspaceId: string, data: TCreativeWriteData) => {
    const current = store.get(id);
    if (current?.workspaceId !== workspaceId) return Promise.reject(new Error("not found"));
    const record = {
      ...current,
      ...data.row,
      showConditions: data.row.showConditions ?? null,
      updatedAt: new Date(),
      ...(data.actionClassIds && {
        triggers: data.actionClassIds.map((actionClassId) => ({ actionClassId })),
      }),
      ...(data.languages && { languages: toLanguages(data.languages) }),
    } as TCreativeRecord;
    store.set(id, record);
    return Promise.resolve(withRelations(record));
  }),
  updateCreativeLifecycleColumns: vi.fn(
    (_tx: unknown, id: string, workspaceId: string, columns: Partial<TCreativeRecord>) => {
      const current = store.get(id);
      if (current?.workspaceId !== workspaceId) return Promise.reject(new Error("not found"));
      const record = { ...current, ...columns, updatedAt: new Date() } as TCreativeRecord;
      store.set(id, record);
      return Promise.resolve(withRelations(record));
    }
  ),
  // The selection itself is the database's; `repository.integration.test.ts` proves it against Postgres.
  pauseSurveyCreativeRecords: vi.fn((_tx: unknown, surveyId: string, workspaceId: string) => {
    const paused = [...store.values()].filter(
      (record) =>
        record.surveyId === surveyId &&
        record.workspaceId === workspaceId &&
        record.archivedAt === null &&
        record.status === "inProgress"
    );
    for (const record of paused) {
      store.set(record.id, { ...record, status: "paused", updatedAt: new Date() });
    }
    return Promise.resolve(paused.map(({ id }) => id));
  }),
  deleteCreativeRecord: vi.fn((id: string) => {
    store.delete(id);
    return Promise.resolve();
  }),
  lockDestinationPopup: vi.fn((_tx: unknown, popupId: string, workspaceId: string) => {
    const record = store.get(popupId);
    return Promise.resolve(
      record?.workspaceId === workspaceId
        ? { id: record.id, type: record.type, archivedAt: record.archivedAt }
        : null
    );
  }),
  findWorkspaceDefaultBrandKitId: vi.fn(() => Promise.resolve(DEFAULT_KIT_ID)),
  lockPopupForDelete: vi.fn((_tx: unknown, id: string, workspaceId: string) =>
    Promise.resolve(store.get(id)?.workspaceId === workspaceId)
  ),
}));

// The Pop-up side of a Destination over the same store; `linked-creatives.integration.test.ts` runs the
// real queries behind `deleteCreative` against PostgreSQL.
vi.mock("@/modules/ee/creatives/lib/linked-creatives", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/creatives/lib/linked-creatives")>()),
  findPopupOpeners: vi.fn((_tx: unknown, { popupId }: { popupId: string }) =>
    Promise.resolve(
      [...store.values()]
        .filter((record) => record.popupId === popupId && record.archivedAt === null)
        .map(({ id, name }) => ({ id, name }))
    )
  ),
  unlinkArchivedPopupOpeners: vi.fn((_tx: unknown, { popupId }: { popupId: string }) => {
    const unlinked = [...store.values()].filter(
      (record) => record.popupId === popupId && record.archivedAt !== null
    );
    for (const record of unlinked) store.set(record.id, { ...record, popupId: null });
    return Promise.resolve(unlinked.map(({ id, name }) => ({ id, name })));
  }),
}));

// Kits usable in the workspace: the Workspace default and one more; any other is of another organization.
vi.mock("@/modules/brand-kits/lib/kit-use", () => ({
  lockBrandKitsForUse: vi.fn((_tx: unknown, { brandKitIds }: { brandKitIds: string[] }) => {
    const verdict = (id: string) => {
      if (id === DEFAULT_KIT_ID || id === OTHER_KIT_ID) return "usable";
      return id === UNAVAILABLE_KIT_ID ? "not_available" : "not_found";
    };
    return Promise.resolve(new Map(brandKitIds.map((id) => [id, verdict(id)])));
  }),
}));
// The authorization half of a kit's use (SpiceDB); `kit-use-check.test.ts` covers it. Usable unless a test says not.
vi.mock("@/modules/brand-kits/lib/kit-use-check", () => ({ assertBrandKitUsable: vi.fn() }));
// A Pop-up's uploads as storage holds them: an image of its name's type, unless the test stores other bytes
// under a name. Reading them back is how a save tells an upload's type from its bytes.
const storedFileBytes = new Map<string, Uint8Array>();
const PNG_HEAD = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
const GIF_HEAD = new TextEncoder().encode("GIF89a\u0001\u0000\u0001\u0000\u0080\u0000");
vi.mock("@/modules/storage/service", () => ({
  getFileStreamForDownload: vi.fn((fileName: string) => {
    const bytes = storedFileBytes.get(fileName) ?? (fileName.endsWith(".gif") ? GIF_HEAD : PNG_HEAD);
    return Promise.resolve({
      ok: true,
      data: {
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(bytes);
            controller.close();
          },
        }),
        contentType: "application/octet-stream",
        contentLength: bytes.length,
      },
    });
  }),
}));
vi.mock("@/modules/ee/creatives/lib/popup-uploads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/ee/creatives/lib/popup-uploads")>()),
  getInstanceOrigins: () => ["https://app.formbricks.test"],
}));

// ---- The stored daily counts (ENG-4000), as the flush job leaves them. ----
type TStoredDeviceCount = TCreativeDayDeviceCount & { creativeId: string };
type TStoredPageCount = TCreativePageCount & { creativeId: string; date: string };
const storedDeviceCounts: TStoredDeviceCount[] = [];
const storedPageCounts: TStoredPageCount[] = [];

vi.mock("@/modules/ee/creatives/lib/stats-repository", () => ({
  findCreativeDayDeviceCounts: vi.fn((creativeId: string, _workspaceId: string, from: string, to: string) =>
    Promise.resolve(
      storedDeviceCounts
        .filter((row) => row.creativeId === creativeId && row.date >= from && row.date <= to)
        .map(({ creativeId: _creativeId, ...row }) => row)
    )
  ),
  // Sums each page over the range. The real query also folds everything past `limit` into `(other)`,
  // which the integration test proves against Postgres; these tests stay under the limit.
  findCreativePageCounts: vi.fn((creativeId: string, _workspaceId: string, from: string, to: string) => {
    const byPage = new Map<string, TCreativePageCount>();
    for (const row of storedPageCounts) {
      if (row.creativeId !== creativeId || row.date < from || row.date > to) continue;
      const sum = byPage.get(row.page) ?? { page: row.page, impressions: 0, clicks: 0 };
      byPage.set(row.page, {
        page: row.page,
        impressions: sum.impressions + row.impressions,
        clicks: sum.clicks + row.clicks,
      });
    }
    return Promise.resolve([...byPage.values()]);
  }),
}));

const API_KEY: TV3Authentication = {
  type: "apiKey",
  apiKeyId: "clak1234567890123456789012",
  organizationId: ORGANIZATION_ID,
  organizationAccess: { accessControl: { read: true, write: true } },
  workspacePermissions: [],
} as unknown as TV3Authentication;
const SESSION: TV3Authentication = { user: { id: USER_ID }, expires: "2099-01-01" };

const base = { authentication: API_KEY, requestId: "req_1", instance: "/api/v3/creatives" };

const grantAccess = () =>
  vi.mocked(requireV3WorkspaceAccess).mockImplementation((_auth, workspaceId) =>
    Promise.resolve({
      workspaceId,
      organizationId: ORGANIZATION_ID,
    })
  );

const grantReadOnlyAccess = () =>
  vi
    .mocked(requireV3WorkspaceAccess)
    .mockImplementation((_auth, _workspaceId, permission) =>
      Promise.resolve(
        permission === "read"
          ? { workspaceId: WORKSPACE_ID, organizationId: ORGANIZATION_ID }
          : Response.json({ code: "forbidden" }, { status: 403 })
      )
    );

const feedbackButton = (overrides: Record<string, unknown> = {}): TV3CreateCreativeBody =>
  ZV3CreateCreativeBody.parse({
    workspaceId: WORKSPACE_ID,
    name: "Site feedback tab",
    type: "feedbackButton",
    content: { label: { "en-US": "Feedback" }, icon: "messageSquare" },
    destination: { type: "survey", surveyId: APP_SURVEY_ID },
    ...overrides,
  });

const banner = (overrides: Record<string, unknown> = {}): TV3CreateCreativeBody =>
  ZV3CreateCreativeBody.parse({
    workspaceId: WORKSPACE_ID,
    name: "Maintenance notice",
    type: "banner",
    content: {
      message: { "en-US": [{ text: "Maintenance tonight." }] },
      button: null,
      dismissible: true,
      accessibleName: null,
    },
    ...overrides,
  });

const patch = (body: Record<string, unknown>): TV3PatchCreativeBody => ZV3PatchCreativeBody.parse(body);

const readCreative = async (response: Response) => zCreativeResource.parse((await readJson(response)).data);

const invalidParamNames = async (response: Response) => {
  const { invalid_params: params } = await readJson(response);
  assert.isDefined(params);
  return params.map(({ name }) => name);
};

const firstInvalidParam = async (response: Response) => {
  const { invalid_params: params } = await readJson(response);
  assert.isDefined(params);
  return params[0];
};

/** Narrows a creative resource to a Pop-up, so a test can read its Sections. */
const asPopup = (creative: Awaited<ReturnType<typeof readCreative>>) => {
  if (creative.type !== "popup") throw new Error(`Expected a Pop-up, got ${creative.type}`);
  return creative;
};

/** Creates a creative through the operation and returns its resource, checked against the contract. */
const created = async (body: TV3CreateCreativeBody) => {
  const response = await createV3Creative({ ...base, body });
  expect(response.status).toBe(201);
  return readCreative(response);
};

const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

beforeEach(() => {
  vi.clearAllMocks();
  store.clear();
  storedDeviceCounts.length = 0;
  storedPageCounts.length = 0;
  grantAccess();
  vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(true);
  vi.mocked(getCreativesAccess).mockResolvedValue("full");
});

describe("createV3Creative", () => {
  test("creates a draft feedback button with the default styling, opening its app survey as a popup", async () => {
    const response = await createV3Creative({ ...base, body: feedbackButton() });
    const data = await readCreative(response);

    expect(response.status).toBe(201);
    expect(response.headers.get("Location")).toBe(`/api/v3/creatives/${data.id}`);
    expect(data).toMatchObject({
      type: "feedbackButton",
      status: "draft",
      displayStatus: "draft",
      displayStatusReason: null,
      publishedAt: null,
      archivedAt: null,
      creator: null,
      defaultLanguage: "en-US",
      languages: [{ code: "en-US", default: true, enabled: true }],
      destination: { type: "survey", surveyId: APP_SURVEY_ID, surveyName: "Site feedback", opensAs: "popup" },
      distribution: { showOn: "pageView", triggers: [], conditions: null, displayPercentage: null },
      styling: { position: { desktop: { edge: "right", offset: 50 }, phone: null } },
      warnings: [],
    });
  });

  test("records the signed-in user as the creator", async () => {
    const response = await createV3Creative({ ...base, authentication: SESSION, body: feedbackButton() });

    expect((await readCreative(response)).creator).toEqual({ name: "Jane Doe" });
  });

  test("publishes straight away when a status is given, stamping publishedAt", async () => {
    const data = await created(feedbackButton({ status: "inProgress" }));

    expect(data.status).toBe("inProgress");
    expect(data.displayStatus).toBe("active");
    expect(data.publishedAt).not.toBeNull();
  });

  test("a link survey opens in a new tab, as does a link", async () => {
    const survey = await created(
      feedbackButton({ destination: { type: "survey", surveyId: LINK_SURVEY_ID } })
    );
    const link = await created(
      feedbackButton({ destination: { type: "link", url: "https://example.com/help" } })
    );

    expect(survey.destination).toMatchObject({ type: "survey", opensAs: "newTab" });
    expect(link.destination).toEqual({ type: "link", url: "https://example.com/help", opensAs: "newTab" });
  });

  test("a published creative before its start is scheduled, and one whose survey is paused is paused with the reason", async () => {
    const scheduled = await created(
      feedbackButton({ status: "inProgress", schedule: { startAt: hoursFromNow(2), endAt: null } })
    );
    const pausedWithSurvey = await created(
      feedbackButton({ status: "inProgress", destination: { type: "survey", surveyId: PAUSED_SURVEY_ID } })
    );

    expect(scheduled.displayStatus).toBe("scheduled");
    expect(pausedWithSurvey).toMatchObject({
      displayStatus: "paused",
      displayStatusReason: "surveyNotActive",
    });
  });

  test.each([
    ["Restricted", RESTRICTED_SURVEY_ID],
    ["with a pending visibility change", PENDING_SURVEY_ID],
    ["single-use", SINGLE_USE_SURVEY_ID],
    ["PIN-protected", PIN_SURVEY_ID],
    ["in another workspace", FOREIGN_SURVEY_ID],
    ["unknown", UNKNOWN_ID],
  ])("refuses a %s survey as the Destination", async (_kind, surveyId) => {
    const response = await createV3Creative({
      ...base,
      body: feedbackButton({ destination: { type: "survey", surveyId } }),
    });
    const body = await readJson(response);

    expect(response.status).toBe(422);
    expect(body.invalid_params).toEqual([
      expect.objectContaining({ name: "destination.surveyId", code: "invalid_reference" }),
    ]);
    expect(insertCreativeRecord).not.toHaveBeenCalled();
  });

  test("publishing needs a Destination, a label and, when showing on an action, an action", async () => {
    const response = await createV3Creative({
      ...base,
      body: feedbackButton({
        status: "inProgress",
        destination: null,
        content: { label: { "en-US": "  " }, icon: null },
        distribution: { showOn: "action", triggers: [], conditions: null, displayPercentage: null },
      }),
    });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual([
      "destination",
      "content.label.en-US",
      "distribution.triggers",
    ]);
  });

  test("a draft may still lack them, and says so in its warnings", async () => {
    const data = await created(
      feedbackButton({
        destination: null,
        distribution: { showOn: "action", triggers: [], conditions: null, displayPercentage: null },
      })
    );

    expect(data.warnings.map(({ code }) => code)).toEqual(["destinationMissing", "actionMissing"]);
  });

  test("texts must hold the default language and only declared ones", async () => {
    const response = await createV3Creative({
      ...base,
      body: feedbackButton({
        defaultLanguage: "de-DE",
        languages: [{ code: "fr-FR", enabled: true }],
        content: { label: { "en-US": "Feedback", "fr-FR": "Avis" }, icon: null },
      }),
    });
    const { invalid_params: invalidParams } = await readJson(response);

    expect(response.status).toBe(422);
    expect(invalidParams).toEqual([
      expect.objectContaining({ name: "content.label", code: "missing_translation" }),
      expect.objectContaining({ name: "content.label.en-US", code: "unsupported_locale" }),
    ]);
  });

  test("declared languages come back with the default first, and a missing translation is fine", async () => {
    const data = await created(
      feedbackButton({
        languages: [
          { code: "de-DE", enabled: false },
          { code: "es-US", enabled: true },
        ],
      })
    );

    expect(data.languages).toEqual([
      { code: "en-US", default: true, enabled: true },
      { code: "de-DE", default: false, enabled: false },
      { code: "es-US", default: false, enabled: true },
    ]);
  });

  test("stores Use browser language by default as sent, and never chosen when omitted", async () => {
    expect((await created(feedbackButton())).autoSelectLanguage).toBeNull();
    expect((await created(feedbackButton({ autoSelectLanguage: true }))).autoSelectLanguage).toBe(true);
  });

  test("a banner without a button is a notice only and can't open anything", async () => {
    const notice = await created(banner({ status: "inProgress" }));
    const response = await createV3Creative({
      ...base,
      body: banner({ destination: { type: "link", url: "https://example.com" } }),
    });

    expect(notice).toMatchObject({ displayStatus: "active", destination: null, warnings: [] });
    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["destination"]);
  });

  test("a banner with a button needs a Destination to publish", async () => {
    const response = await createV3Creative({
      ...base,
      body: banner({
        status: "inProgress",
        content: {
          message: { "en-US": [{ text: "Tell us how we did" }] },
          button: { label: { "en-US": "Continue" } },
          dismissible: true,
          accessibleName: null,
        },
      }),
    });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["destination"]);
  });

  test("triggers must be the workspace's own actions, listed once, and only with showOn action", async () => {
    const unknown = await createV3Creative({
      ...base,
      body: feedbackButton({
        distribution: {
          showOn: "action",
          triggers: [{ actionClassId: ACTION_CLASS_ID }, { actionClassId: UNKNOWN_ID }],
          conditions: null,
          displayPercentage: null,
        },
      }),
    });
    const misplaced = await createV3Creative({
      ...base,
      body: feedbackButton({
        distribution: {
          showOn: "pageView",
          triggers: [{ actionClassId: ACTION_CLASS_ID }, { actionClassId: ACTION_CLASS_ID }],
          conditions: null,
          displayPercentage: null,
        },
      }),
    });

    expect(unknown.status).toBe(422);
    expect(await invalidParamNames(unknown)).toEqual(["distribution.triggers[1].actionClassId"]);
    expect(misplaced.status).toBe(422);
    expect(await invalidParamNames(misplaced)).toEqual([
      "distribution.triggers",
      "distribution.triggers[1].actionClassId",
    ]);
  });

  test("the schedule must end after it starts", async () => {
    const start = hoursFromNow(5);
    const response = await createV3Creative({
      ...base,
      body: feedbackButton({ schedule: { startAt: start, endAt: start } }),
    });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["schedule.endAt"]);
  });

  test("an empty Show when group is stored as no conditions", async () => {
    const data = await created(
      feedbackButton({
        distribution: {
          showOn: "pageView",
          triggers: [],
          conditions: { id: "k3m9q2w7e5r1t8y4u6i0o2p5", connector: "and", conditions: [] },
          displayPercentage: 50,
        },
      })
    );

    expect(data.distribution).toEqual({
      showOn: "pageView",
      triggers: [],
      conditions: null,
      displayPercentage: 50,
      delaySeconds: 0,
    });
  });

  test("needs read/write access to the workspace", async () => {
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(new Response(null, { status: 403 }));

    const response = await createV3Creative({ ...base, body: feedbackButton() });

    expect(response.status).toBe(403);
    expect(requireV3WorkspaceAccess).toHaveBeenCalledWith(
      API_KEY,
      WORKSPACE_ID,
      "readWrite",
      "req_1",
      "/api/v3/creatives"
    );
    expect(insertCreativeRecord).not.toHaveBeenCalled();
  });
});

describe("the route schemas", () => {
  test("refuse Show when conditions the shared rules reject, naming the condition", () => {
    const result = ZV3CreateCreativeBody.safeParse({
      workspaceId: WORKSPACE_ID,
      name: "Tab",
      type: "feedbackButton",
      content: { label: { "en-US": "Feedback" }, icon: null },
      distribution: {
        showOn: "pageView",
        triggers: [],
        conditions: {
          id: "k3m9q2w7e5r1t8y4u6i0o2p5",
          connector: "and",
          conditions: [
            {
              id: "x8c2v6b4n1m7q9w3e5r0t2y6",
              leftOperand: { type: "device", value: "deviceType" },
              operator: "contains",
              rightOperand: { type: "static", value: "phone" },
            },
          ],
        },
        displayPercentage: null,
      },
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map(({ path }) => path.slice(0, 2))).toEqual([
      ["distribution", "conditions"],
    ]);
  });

  test("refuse NULL bytes anywhere in a body, which PostgreSQL can't store", () => {
    expect(ZV3PatchCreativeBody.safeParse({ name: "Tab\u0000" }).success).toBe(false);
  });
});

describe("getV3Creative", () => {
  test("reads a creative through its own workspace, with read access", async () => {
    const { id } = await created(feedbackButton());
    vi.mocked(requireV3WorkspaceAccess).mockClear();

    const response = await getV3Creative({ ...base, creativeId: id });

    expect(response.status).toBe(200);
    expect((await readCreative(response)).id).toBe(id);
    expect(requireV3WorkspaceAccess).toHaveBeenCalledWith(
      API_KEY,
      WORKSPACE_ID,
      "read",
      "req_1",
      base.instance
    );
  });

  test("an unknown creative answers the same 403 as one the caller can't see", async () => {
    const { id } = await created(feedbackButton());
    const unknown = await getV3Creative({ ...base, creativeId: UNKNOWN_ID });
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(
      Response.json({ code: "forbidden" }, { status: 403 })
    );
    const hidden = await getV3Creative({ ...base, creativeId: id });

    expect(unknown.status).toBe(403);
    expect(hidden.status).toBe(403);
    expect(requireV3WorkspaceAccess).toHaveBeenCalledTimes(2);
  });
});

describe("patchV3Creative", () => {
  test("replaces each group it sends whole and leaves the others alone", async () => {
    const original = await created(
      feedbackButton({
        distribution: {
          showOn: "action",
          triggers: [{ actionClassId: ACTION_CLASS_ID }, { actionClassId: OTHER_ACTION_CLASS_ID }],
          conditions: null,
          displayPercentage: 25,
        },
        schedule: { startAt: hoursFromNow(1), endAt: null },
      })
    );

    const response = await patchV3Creative({
      ...base,
      creativeId: original.id,
      body: patch({
        name: "Renamed",
        distribution: {
          showOn: "action",
          triggers: [{ actionClassId: OTHER_ACTION_CLASS_ID }],
          conditions: null,
          displayPercentage: null,
        },
      }),
    });
    const data = await readCreative(response);

    expect(response.status).toBe(200);
    expect(data.name).toBe("Renamed");
    expect(data.distribution).toEqual({
      showOn: "action",
      triggers: [{ actionClassId: OTHER_ACTION_CLASS_ID }],
      conditions: null,
      displayPercentage: null,
      delaySeconds: 0,
    });
    expect(data.schedule).toEqual(original.schedule);
    expect(data.content).toEqual(original.content);
    expect(data.destination).toEqual(original.destination);
  });

  test("changes Use browser language by default only when it is sent", async () => {
    const { id } = await created(feedbackButton({ autoSelectLanguage: true }));
    const patchAndRead = async (body: Record<string, unknown>) =>
      readCreative(await patchV3Creative({ ...base, creativeId: id, body: patch(body) }));

    expect((await patchAndRead({ name: "Renamed" })).autoSelectLanguage).toBe(true);
    expect((await patchAndRead({ autoSelectLanguage: false })).autoSelectLanguage).toBe(false);
  });

  test("refuses content or styling of the other type: a creative's type never changes", async () => {
    const { id } = await created(feedbackButton());

    const response = await patchV3Creative({
      ...base,
      creativeId: id,
      body: patch({
        content: {
          message: { "en-US": [{ text: "Hi" }] },
          button: null,
          dismissible: false,
          accessibleName: null,
        },
        styling: {
          position: { desktop: { placement: "bottom", layout: "overlay" }, phone: null },
          theme: {
            customStyles: false,
            backgroundColor: null,
            textColor: null,
            borderColor: null,
            fontWeight: null,
            fontSize: { desktop: null, phone: null },
            paddingX: { desktop: null, phone: null },
            paddingY: { desktop: null, phone: null },
          },
        },
      }),
    });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["content", "styling"]);
    expect(replaceCreativeRecord).not.toHaveBeenCalled();
  });

  test("publishes, pauses, closes and reopens through status, keeping the first publish time", async () => {
    const { id } = await created(feedbackButton());
    const statusAfter = async (status: string) => {
      const response = await patchV3Creative({ ...base, creativeId: id, body: patch({ status }) });
      expect(response.status).toBe(200);
      return readCreative(response);
    };

    const published = await statusAfter("inProgress");
    const paused = await statusAfter("paused");
    const closed = await statusAfter("completed");
    const reopened = await statusAfter("inProgress");

    expect([published, paused, closed, reopened].map(({ displayStatus }) => displayStatus)).toEqual([
      "active",
      "paused",
      "closed",
      "active",
    ]);
    expect(reopened.publishedAt).toBe(published.publishedAt);
  });

  test("a published creative can't go back to Draft", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));

    const response = await patchV3Creative({ ...base, creativeId: id, body: patch({ status: "draft" }) });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["status"]);
  });

  test("checks the publish rules against the creative as it would be after the change", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));

    const response = await patchV3Creative({ ...base, creativeId: id, body: patch({ destination: null }) });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["destination"]);
  });

  describe("taking down a creative that no longer meets the publish rules", () => {
    const statusChange = async (id: string, body: Record<string, unknown>) => {
      const response = await patchV3Creative({ ...base, creativeId: id, body: patch(body) });
      return { status: response.status, invalidParams: response.ok ? [] : await invalidParamNames(response) };
    };

    test("pauses or closes one whose last action was deleted, but doesn't resume it", async () => {
      const { id } = await created(
        feedbackButton({
          status: "inProgress",
          distribution: {
            showOn: "action",
            triggers: [{ actionClassId: ACTION_CLASS_ID }],
            conditions: null,
            displayPercentage: null,
          },
        })
      );
      // Deleting the action cascades to the creative's trigger.
      store.set(id, { ...store.get(id)!, triggers: [] });

      expect(await statusChange(id, { status: "paused" })).toEqual({ status: 200, invalidParams: [] });
      expect(await statusChange(id, { status: "completed" })).toEqual({ status: 200, invalidParams: [] });
      expect(await statusChange(id, { status: "inProgress" })).toEqual({
        status: 422,
        invalidParams: ["distribution.triggers"],
      });
    });

    test("closes one whose survey was unlinked, but doesn't reopen it", async () => {
      const { id } = await created(feedbackButton({ status: "inProgress" }));
      // The archive purge unlinks every creative of the survey it deletes.
      store.set(id, { ...store.get(id)!, surveyId: null });

      expect(await statusChange(id, { status: "completed" })).toEqual({ status: 200, invalidParams: [] });
      expect(await statusChange(id, { status: "inProgress" })).toEqual({
        status: 422,
        invalidParams: ["destination"],
      });
    });

    test("still checks a change made alongside, and a Draft being paused, which publishes it", async () => {
      const { id: published } = await created(feedbackButton({ status: "inProgress" }));
      store.set(published, { ...store.get(published)!, surveyId: null });
      const { id: draft } = await created(feedbackButton({ destination: null }));

      expect(await statusChange(published, { status: "paused", name: "Renamed" })).toEqual({
        status: 422,
        invalidParams: ["destination"],
      });
      expect(await statusChange(draft, { status: "paused" })).toEqual({
        status: 422,
        invalidParams: ["destination"],
      });
    });
  });

  test("checks a survey being linked, but not one already linked when something else changes", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));
    const relink = await patchV3Creative({
      ...base,
      creativeId: id,
      body: patch({ destination: { type: "survey", surveyId: RESTRICTED_SURVEY_ID } }),
    });
    // The stored survey turns Restricted afterwards (it can't through the app, but a stored link must
    // never block an unrelated edit); the resource warns instead.
    store.set(id, { ...store.get(id)!, surveyId: RESTRICTED_SURVEY_ID });
    const rename = await patchV3Creative({ ...base, creativeId: id, body: patch({ name: "Renamed" }) });

    expect(relink.status).toBe(422);
    expect(await invalidParamNames(relink)).toEqual(["destination.surveyId"]);
    expect(rename.status).toBe(200);
    expect((await readCreative(rename)).warnings).toEqual([
      expect.objectContaining({ code: "destinationNotAllowed" }),
    ]);
  });

  test("an archived creative is read-only until restored", async () => {
    const { id } = await created(feedbackButton());
    await archiveV3Creative({ ...base, creativeId: id });

    const response = await patchV3Creative({ ...base, creativeId: id, body: patch({ name: "Renamed" }) });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["archivedAt"]);
  });

  test("an empty patch changes nothing", async () => {
    const original = await created(feedbackButton());

    const response = await patchV3Creative({ ...base, creativeId: original.id, body: patch({}) });

    expect(response.status).toBe(200);
    expect((await readCreative(response)).updatedAt).toBe(original.updatedAt);
    expect(replaceCreativeRecord).not.toHaveBeenCalled();
  });

  test("needs read/write access", async () => {
    const { id } = await created(feedbackButton());
    grantReadOnlyAccess();

    const response = await patchV3Creative({ ...base, creativeId: id, body: patch({ name: "Renamed" }) });

    expect(response.status).toBe(403);
    expect(replaceCreativeRecord).not.toHaveBeenCalled();
  });
});

/**
 * Two requests on one creative, interleaved: the next request reads the creative, then `meanwhile`
 * runs to completion, and only then does that request go on to write. A write must build on what
 * `meanwhile` committed, not on its own earlier read (ENG-6602 review).
 */
const interleave = (meanwhile: () => Promise<unknown>) =>
  vi.mocked(findCreativeRecord).mockImplementationOnce(async (id: string, workspaceId: string) => {
    const stored = store.get(id);
    const read = stored?.workspaceId === workspaceId ? withRelations(stored) : null;
    await meanwhile();
    return read;
  });

describe("concurrent writes", () => {
  test("a stale rename keeps a pause made meanwhile", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));
    interleave(() => patchV3Creative({ ...base, creativeId: id, body: patch({ status: "paused" }) }));

    const response = await patchV3Creative({ ...base, creativeId: id, body: patch({ name: "Renamed" }) });

    expect(response.status).toBe(200);
    expect((await readJson(response)).data).toMatchObject({ name: "Renamed", status: "paused" });
    expect(store.get(id)).toMatchObject({ name: "Renamed", status: "paused" });
  });

  test("a stale rename can't bring back a creative archived meanwhile", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));
    interleave(() => archiveV3Creative({ ...base, creativeId: id }));

    const response = await patchV3Creative({ ...base, creativeId: id, body: patch({ name: "Renamed" }) });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["archivedAt"]);
    expect(store.get(id)).toMatchObject({ name: "Site feedback tab", archivedAt: expect.any(Date) });
  });

  describe("and its survey restricted meanwhile", () => {
    const LATER_RESTRICTED_SURVEY_ID = "clsx1234567890123456789012";

    /** Restricting the survey, as the survey side does it: it unlinks the archived creatives first. */
    const restrictSurvey = () => {
      SURVEYS.set(
        LATER_RESTRICTED_SURVEY_ID,
        surveyFacts(LATER_RESTRICTED_SURVEY_ID, { visibility: "restricted" })
      );
      for (const [id, record] of store) {
        if (record.surveyId === LATER_RESTRICTED_SURVEY_ID && record.archivedAt) {
          store.set(id, { ...record, surveyId: null });
        }
      }
    };

    const linkedCreative = () =>
      created(
        feedbackButton({
          status: "inProgress",
          destination: { type: "survey", surveyId: LATER_RESTRICTED_SURVEY_ID },
        })
      );

    beforeEach(() => {
      SURVEYS.set(LATER_RESTRICTED_SURVEY_ID, surveyFacts(LATER_RESTRICTED_SURVEY_ID));
      return () => {
        SURVEYS.delete(LATER_RESTRICTED_SURVEY_ID);
      };
    });

    test("a stale rename after Archive and Restrict doesn't relink, unarchive or resume it", async () => {
      const { id } = await linkedCreative();
      interleave(async () => {
        await archiveV3Creative({ ...base, creativeId: id });
        restrictSurvey();
      });

      const response = await patchV3Creative({ ...base, creativeId: id, body: patch({ name: "Renamed" }) });

      expect(response.status).toBe(422);
      expect(store.get(id)).toMatchObject({
        name: "Site feedback tab",
        surveyId: null,
        archivedAt: expect.any(Date),
      });
    });

    test("an editor still showing the survey can't link it again once it is Restricted", async () => {
      const { id } = await linkedCreative();
      // Relinked elsewhere meanwhile, which frees the survey to be restricted.
      interleave(async () => {
        await patchV3Creative({
          ...base,
          creativeId: id,
          body: patch({ destination: { type: "survey", surveyId: APP_SURVEY_ID } }),
        });
        restrictSurvey();
      });

      const response = await patchV3Creative({
        ...base,
        creativeId: id,
        body: patch({
          name: "Renamed",
          destination: { type: "survey", surveyId: LATER_RESTRICTED_SURVEY_ID },
        }),
      });

      expect(response.status).toBe(422);
      expect(await invalidParamNames(response)).toEqual(["destination.surveyId"]);
      expect(store.get(id)?.surveyId).toBe(APP_SURVEY_ID);
    });
  });

  describe("with expectedUpdatedAt", () => {
    const READ_AT = new Date("2026-10-16T09:30:00.000Z");

    /** A creative last written at `READ_AT`, so a write made now is told apart from it. */
    const readCreative = async (): Promise<string> => {
      const { id } = await created(feedbackButton({ status: "inProgress" }));
      store.set(id, { ...store.get(id)!, updatedAt: READ_AT });
      return id;
    };

    test("applies the change when the creative is as the caller read it", async () => {
      const id = await readCreative();

      const response = await patchV3Creative({
        ...base,
        creativeId: id,
        body: patch({ name: "Renamed", expectedUpdatedAt: READ_AT.toISOString() }),
      });

      expect(response.status).toBe(200);
      expect(store.get(id)?.name).toBe("Renamed");
    });

    test("answers 409 when it changed since, naming both times, and writes nothing", async () => {
      const id = await readCreative();
      interleave(() => patchV3Creative({ ...base, creativeId: id, body: patch({ status: "paused" }) }));

      const response = await patchV3Creative({
        ...base,
        creativeId: id,
        body: patch({ name: "Renamed", expectedUpdatedAt: READ_AT.toISOString() }),
      });

      expect(response.status).toBe(409);
      expect(await readJson(response)).toMatchObject({
        code: "conflict",
        details: {
          expectedUpdatedAt: READ_AT.toISOString(),
          currentUpdatedAt: store.get(id)?.updatedAt.toISOString(),
        },
      });
      expect(store.get(id)).toMatchObject({ name: "Site feedback tab", status: "paused" });
    });

    test("a stale one fails even when the patch would change nothing", async () => {
      const id = await readCreative();
      await patchV3Creative({ ...base, creativeId: id, body: patch({ status: "paused" }) });

      const response = await patchV3Creative({
        ...base,
        creativeId: id,
        body: patch({ expectedUpdatedAt: READ_AT.toISOString() }),
      });

      expect(response.status).toBe(409);
    });
  });
});

/** ENG-3998: a creative's own Custom CSS sits behind the survey CSS plan gate and the same processor. */
describe("custom CSS", () => {
  const theme = (overrides: Record<string, unknown>) => ({
    position: { desktop: { edge: "right", offset: 50 }, phone: null },
    theme: {
      customStyles: true,
      backgroundColor: null,
      textColor: null,
      borderColor: null,
      borderRadius: null,
      fontWeight: null,
      fontSize: { desktop: null, phone: null },
      paddingX: { desktop: null, phone: null },
      paddingY: { desktop: null, phone: null },
      ...overrides,
    },
  });
  const CSS = { light: ".fb-creative-button { letter-spacing: 1px; }", dark: null };

  test("is stored as written and comes back as source", async () => {
    const data = await created(feedbackButton({ styling: theme({ customCss: CSS, pageFont: true }) }));

    expect(data.styling.theme).toMatchObject({ customCss: CSS, pageFont: true });
  });

  test("adding or editing it needs the plan", async () => {
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

    const response = await createV3Creative({
      ...base,
      body: feedbackButton({ styling: theme({ customCss: CSS }) }),
    });

    expect(response.status).toBe(403);
    expect((await readJson(response)).code).toBe("custom_css_plan_required");
    expect(insertCreativeRecord).not.toHaveBeenCalled();
  });

  test("removing it, or sending it back unchanged, needs no plan", async () => {
    const { id } = await created(feedbackButton({ styling: theme({ customCss: CSS }) }));
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

    const unchanged = await patchV3Creative({
      ...base,
      creativeId: id,
      body: patch({ styling: theme({ customCss: CSS, fontWeight: 700 }) }),
    });
    const removed = await patchV3Creative({
      ...base,
      creativeId: id,
      body: patch({ styling: theme({ customCss: null }) }),
    });

    expect(unchanged.status).toBe(200);
    expect(removed.status).toBe(200);
    expect((await readCreative(removed)).styling.theme.customCss).toBeNull();
  });

  test("CSS the processor can't read answers 422 naming the field, and nothing is written", async () => {
    const { id } = await created(feedbackButton());

    const response = await patchV3Creative({
      ...base,
      creativeId: id,
      body: patch({ styling: theme({ customCss: { light: "x".repeat(25_000), dark: null } }) }),
    });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["styling.theme.customCss"]);
    expect(replaceCreativeRecord).not.toHaveBeenCalled();
  });
});

describe("archiveV3Creative and restoreV3Creative", () => {
  test("archiving keeps the status; restoring brings it back as a Draft, with its Destination", async () => {
    const { id, publishedAt } = await created(feedbackButton({ status: "inProgress" }));

    const archived = await readCreative(await archiveV3Creative({ ...base, creativeId: id }));
    const restored = await readCreative(await restoreV3Creative({ ...base, creativeId: id }));

    expect(archived).toMatchObject({ status: "inProgress", displayStatus: "archived" });
    expect(archived.archivedAt).not.toBeNull();
    expect(restored).toMatchObject({
      status: "draft",
      displayStatus: "draft",
      archivedAt: null,
      publishedAt,
      destination: { type: "survey", surveyId: APP_SURVEY_ID },
      warnings: [],
    });
  });

  test.each(["paused", "completed"] as const)(
    "a %s creative comes back as a Draft too, so it never reappears on a site by surprise",
    async (status) => {
      const { id } = await created(feedbackButton({ status: "inProgress" }));
      await patchV3Creative({ ...base, creativeId: id, body: { status } });
      await archiveV3Creative({ ...base, creativeId: id });

      const restored = await readCreative(await restoreV3Creative({ ...base, creativeId: id }));

      expect(restored).toMatchObject({ status: "draft", displayStatus: "draft" });
    }
  );

  test("a restored Draft can be published again", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));
    await archiveV3Creative({ ...base, creativeId: id });
    await restoreV3Creative({ ...base, creativeId: id });

    const response = await patchV3Creative({ ...base, creativeId: id, body: { status: "inProgress" } });

    expect(response.status).toBe(200);
    expect((await readJson(response)).data).toMatchObject({ status: "inProgress", displayStatus: "active" });
  });

  test("a creative whose survey was unlinked while archived comes back as a Draft", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));
    await archiveV3Creative({ ...base, creativeId: id });
    store.set(id, { ...store.get(id)!, surveyId: null });

    const restored = await readCreative(await restoreV3Creative({ ...base, creativeId: id }));

    expect(restored).toMatchObject({
      status: "draft",
      displayStatus: "draft",
      destination: null,
      warnings: [expect.objectContaining({ code: "destinationMissing" })],
    });
  });

  test("a survey that can no longer be a Destination is unlinked on restore, and it comes back as a Draft", async () => {
    const { id } = await created(feedbackButton({ status: "paused" }));
    await archiveV3Creative({ ...base, creativeId: id });
    store.set(id, { ...store.get(id)!, surveyId: PIN_SURVEY_ID });

    const restored = await readCreative(await restoreV3Creative({ ...base, creativeId: id }));

    expect(restored).toMatchObject({ status: "draft", destination: null });
  });

  test("a notice-only banner, which needs no Destination, comes back as a Draft too", async () => {
    const { id } = await created(banner({ status: "inProgress" }));
    await archiveV3Creative({ ...base, creativeId: id });

    const restored = await readCreative(await restoreV3Creative({ ...base, creativeId: id }));

    expect(restored).toMatchObject({ status: "draft", displayStatus: "draft" });
  });
});

describe("duplicateV3Creative", () => {
  test("copies a creative into a new, unarchived Draft created by the caller", async () => {
    const source = await created(feedbackButton({ status: "inProgress" }));
    await archiveV3Creative({ ...base, creativeId: source.id });

    const response = await duplicateV3Creative({ ...base, authentication: SESSION, creativeId: source.id });
    const data = await readCreative(response);

    expect(response.status).toBe(201);
    expect(response.headers.get("Location")).toBe(`/api/v3/creatives/${data.id}`);
    expect(data.id).not.toBe(source.id);
    expect(data).toMatchObject({
      name: "Site feedback tab (copy)",
      status: "draft",
      displayStatus: "draft",
      publishedAt: null,
      archivedAt: null,
      creator: { name: "Jane Doe" },
      content: source.content,
      styling: source.styling,
      destination: source.destination,
    });
  });

  test("leaves out a survey that can no longer be a Destination", async () => {
    const source = await created(feedbackButton());
    store.set(source.id, { ...store.get(source.id)!, surveyId: SINGLE_USE_SURVEY_ID });

    const data = await readCreative(await duplicateV3Creative({ ...base, creativeId: source.id }));

    expect(data.destination).toBeNull();
    expect(data.warnings).toEqual([expect.objectContaining({ code: "destinationMissing" })]);
  });
});

describe("deleteV3Creative", () => {
  test("deletes the creative for good", async () => {
    const { id } = await created(feedbackButton());

    const response = await deleteV3Creative({ ...base, creativeId: id });

    expect(response.status).toBe(204);
    expect((await getV3Creative({ ...base, creativeId: id })).status).toBe(403);
  });

  test("an unknown creative answers 403", async () => {
    expect((await deleteV3Creative({ ...base, creativeId: UNKNOWN_ID })).status).toBe(403);
  });
});

describe("listV3Creatives", () => {
  const list = (query: string) =>
    listV3Creatives({ ...base, searchParams: new URLSearchParams(`workspaceId=${WORKSPACE_ID}&${query}`) });

  test("passes the filters to the page query and hands back a cursor when more rows follow", async () => {
    const first = await created(feedbackButton({ name: "A" }));
    const second = await created(feedbackButton({ name: "B" }));
    vi.mocked(findCreativeRecordsPage).mockResolvedValue([store.get(first.id)!, store.get(second.id)!]);

    const response = await list(
      "limit=1&sortBy=name&filter[name][contains]=feed&filter[type][in]=feedbackButton&filter[displayStatus][in]=paused,archived&surveyId=" +
        APP_SURVEY_ID
    );
    const body: { data: { id: string }[]; meta: { nextCursor: string } } = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.map(({ id }) => id)).toEqual([first.id]);
    expect(body.meta).toEqual({ limit: 1, nextCursor: expect.any(String) });
    expect(findCreativeRecordsPage).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        sortBy: "name",
        take: 2,
        after: null,
        name: "feed",
        types: ["feedbackButton"],
        displayStatuses: ["paused", "archived"],
        surveyId: APP_SURVEY_ID,
      })
    );

    vi.mocked(findCreativeRecordsPage).mockClear();
    const next = await list(
      `limit=1&sortBy=name&filter[name][contains]=feed&filter[type][in]=feedbackButton&filter[displayStatus][in]=paused,archived&surveyId=${APP_SURVEY_ID}&cursor=${body.meta.nextCursor}`
    );
    expect(next.status).toBe(200);
    expect(findCreativeRecordsPage).toHaveBeenCalledWith(
      expect.objectContaining({ after: { value: "A", id: first.id } })
    );
  });

  test("passes the Pop-up filter to the page query", async () => {
    vi.mocked(findCreativeRecordsPage).mockResolvedValue([]);

    expect((await list(`popupId=${UNKNOWN_ID}`)).status).toBe(200);
    expect(findCreativeRecordsPage).toHaveBeenCalledWith(expect.objectContaining({ popupId: UNKNOWN_ID }));
  });

  test("the last page has no cursor", async () => {
    const only = await created(feedbackButton());
    vi.mocked(findCreativeRecordsPage).mockResolvedValue([store.get(only.id)!]);

    expect((await readJson(await list(""))).meta).toEqual({ limit: 20, nextCursor: null });
  });

  test.each([
    ["an unknown parameter", "status=draft", "status"],
    ["an unknown display status", "filter[displayStatus][in]=live", "filter[displayStatus][in].0"],
    ["a limit above the maximum", "limit=251", "limit"],
    ["a cursor that was never issued", "cursor=bm90LWEtY3Vyc29y", "cursor"],
  ])("answers 400 for %s", async (_name, query, param) => {
    const response = await list(query);

    expect(response.status).toBe(400);
    expect(await invalidParamNames(response)).toEqual([param]);
    expect(findCreativeRecordsPage).not.toHaveBeenCalled();
  });

  test("needs read access to the workspace", async () => {
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(Response.json({}, { status: 403 }));

    const response = await list("");

    expect(response.status).toBe(403);
    expect(requireV3WorkspaceAccess).toHaveBeenCalledWith(
      API_KEY,
      WORKSPACE_ID,
      "read",
      "req_1",
      base.instance
    );
    expect(findCreativeRecordsPage).not.toHaveBeenCalled();
  });
});

describe("getV3CreativeStats", () => {
  const stats = (creativeId: string, query: Record<string, string> = {}) =>
    getV3CreativeStats({ ...base, creativeId, query: ZV3CreativeStatsQuery.parse(query) });

  /** The response body, checked against the contract. */
  const statsOf = async (response: Response) => {
    expect(response.status).toBe(200);
    return zCreativeStats.parse((await readJson(response)).data);
  };

  const count = (
    creativeId: string,
    date: string,
    deviceType: TCreativeDayDeviceCount["deviceType"],
    impressions: number,
    clicks: number
  ) => storedDeviceCounts.push({ creativeId, date, deviceType, impressions, clicks });

  const countPage = (creativeId: string, date: string, page: string, impressions: number, clicks: number) =>
    storedPageCounts.push({ creativeId, date, page, impressions, clicks });

  test("counts every UTC day of the range, days without counts included, with totals and Click rate", async () => {
    const { id } = await created(feedbackButton());
    count(id, "2026-10-14", "phone", 30, 3);
    count(id, "2026-10-14", "desktop", 70, 1);
    count(id, "2026-10-16", "desktop", 50, 0);
    count(id, "2026-10-17", "desktop", 999, 9);

    const data = await statsOf(await stats(id, { from: "2026-10-14", to: "2026-10-16" }));

    expect(data).toEqual({
      creativeId: id,
      from: "2026-10-14",
      to: "2026-10-16",
      groupBy: null,
      totals: { impressions: 150, clicks: 4, clickRate: 4 / 150 },
      days: [
        { date: "2026-10-14", impressions: 100, clicks: 4, clickRate: 0.04 },
        { date: "2026-10-15", impressions: 0, clicks: 0, clickRate: null },
        { date: "2026-10-16", impressions: 50, clicks: 0, clickRate: 0 },
      ],
    });
  });

  test("by device type, lists phone, tablet and desktop, the ones without counts too", async () => {
    const { id } = await created(feedbackButton());
    count(id, "2026-10-15", "desktop", 40, 2);
    count(id, "2026-10-16", "desktop", 60, 3);
    count(id, "2026-10-16", "phone", 20, 4);

    const data = await statsOf(await stats(id, { from: "2026-10-15", to: "2026-10-16", groupBy: "device" }));

    expect(data.groupBy).toBe("device");
    expect(data.devices).toEqual([
      { deviceType: "phone", impressions: 20, clicks: 4, clickRate: 0.2 },
      { deviceType: "tablet", impressions: 0, clicks: 0, clickRate: null },
      { deviceType: "desktop", impressions: 100, clicks: 5, clickRate: 0.05 },
    ]);
    expect(data.pages).toBeUndefined();
  });

  test("by page, lists the most Impressions first, then the most Clicks, and `(other)` last", async () => {
    const { id } = await created(feedbackButton());
    countPage(id, "2026-10-15", "example.com/", 10, 1);
    countPage(id, "2026-10-15", "(other)", 50, 0);
    countPage(id, "2026-10-16", "example.com/pricing", 30, 6);
    countPage(id, "2026-10-16", "example.com/", 15, 0);
    countPage(id, "2026-10-16", "example.com/blog", 25, 2);
    countPage(id, "2026-10-16", "example.com/about", 25, 3);

    const data = await statsOf(await stats(id, { from: "2026-10-15", to: "2026-10-16", groupBy: "page" }));

    expect(data.groupBy).toBe("page");
    expect(data.pages).toEqual([
      { page: "example.com/pricing", impressions: 30, clicks: 6, clickRate: 0.2 },
      { page: "example.com/about", impressions: 25, clicks: 3, clickRate: 0.12 },
      { page: "example.com/blog", impressions: 25, clicks: 2, clickRate: 0.08 },
      { page: "example.com/", impressions: 25, clicks: 1, clickRate: 0.04 },
      { page: "(other)", impressions: 50, clicks: 0, clickRate: 0 },
    ]);
    expect(data.devices).toBeUndefined();
  });

  test("covers the 30 UTC days up to today when no range is given, and from 29 days before `to`", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-16T23:30:00-05:00"));
    try {
      const { id } = await created(feedbackButton());

      const latest = await statsOf(await stats(id));
      const ending = await statsOf(await stats(id, { to: "2026-09-30" }));
      const starting = await statsOf(await stats(id, { from: "2026-10-10" }));

      expect([latest.from, latest.to, latest.days.length]).toEqual(["2026-09-18", "2026-10-17", 30]);
      expect([ending.from, ending.to]).toEqual(["2026-09-01", "2026-09-30"]);
      expect([starting.from, starting.to]).toEqual(["2026-10-10", "2026-10-17"]);
    } finally {
      vi.useRealTimers();
    }
  });

  test.each([
    ["`from` after `to`", { from: "2026-10-17", to: "2026-10-16" }, "from"],
    ["a range longer than 366 days", { from: "2025-10-15", to: "2026-10-16" }, "from"],
  ])("answers 400 for %s", async (_name, query, param) => {
    const { id } = await created(feedbackButton());

    const response = await stats(id, query);

    expect(response.status).toBe(400);
    expect(await invalidParamNames(response)).toEqual([param]);
  });

  test("the route refuses a day that isn't `YYYY-MM-DD`, an unknown breakdown and unknown parameters", () => {
    expect(ZV3CreativeStatsQuery.safeParse({ from: "2026-10-16T00:00:00Z" }).success).toBe(false);
    expect(ZV3CreativeStatsQuery.safeParse({ groupBy: "browser" }).success).toBe(false);
    expect(ZV3CreativeStatsQuery.safeParse({ limit: "10" }).success).toBe(false);
  });

  test("a range of exactly 366 days is fine", async () => {
    const { id } = await created(feedbackButton());

    const data = await statsOf(await stats(id, { from: "2025-10-16", to: "2026-10-16" }));

    expect(data.days).toHaveLength(366);
  });

  test("an archived creative keeps its counts, and a duplicate starts with none", async () => {
    const source = await created(feedbackButton());
    count(source.id, "2026-10-16", "phone", 5, 1);
    await archiveV3Creative({ ...base, creativeId: source.id });
    const copy = await readCreative(await duplicateV3Creative({ ...base, creativeId: source.id }));

    const range = { from: "2026-10-16", to: "2026-10-16" };
    expect((await statsOf(await stats(source.id, range))).totals.impressions).toBe(5);
    expect((await statsOf(await stats(copy.id, range))).totals.impressions).toBe(0);
  });

  test("needs read access, and an unknown creative answers the same 403", async () => {
    const { id } = await created(feedbackButton());
    vi.mocked(requireV3WorkspaceAccess).mockImplementation((_auth, workspaceId, permission) =>
      Promise.resolve(
        permission === "read"
          ? { workspaceId, organizationId: ORGANIZATION_ID }
          : Response.json({ code: "forbidden" }, { status: 403 })
      )
    );

    expect((await stats(id)).status).toBe(200);
    expect((await stats(UNKNOWN_ID)).status).toBe(403);

    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(Response.json({}, { status: 403 }));
    expect((await stats(id)).status).toBe(403);
  });
});

describe("pauseV3SurveyCreatives", () => {
  const pauseBody = (surveyId = APP_SURVEY_ID) => ({ workspaceId: WORKSPACE_ID, surveyId });
  const pause = (surveyId?: string, overrides: Partial<Parameters<typeof pauseV3SurveyCreatives>[0]> = {}) =>
    pauseV3SurveyCreatives({ ...base, body: pauseBody(surveyId), ...overrides });

  const auditLog = (): TV3AuditLog => ({
    action: "updated",
    targetType: "creative",
    userId: USER_ID,
    userType: "user",
    targetId: "unknown",
    organizationId: "unknown",
    status: "failure",
    apiUrl: "http://localhost/api/v3/creatives/pause",
  });

  test("pauses the survey's In progress creatives with one write after locking the survey, and names them", async () => {
    const first = await created(feedbackButton({ status: "inProgress" }));
    const second = await created(feedbackButton({ status: "inProgress" }));
    const draft = await created(feedbackButton());

    const response = await pause();
    const data = zPausedCreatives.parse((await readJson(response)).data);

    expect(response.status).toBe(200);
    expect(data.paused).toBe(2);
    expect([...data.creativeIds].sort((a: string, b: string) => a.localeCompare(b))).toEqual(
      [first.id, second.id].sort((a: string, b: string) => a.localeCompare(b))
    );
    expect(store.get(first.id)?.status).toBe("paused");
    expect(store.get(draft.id)?.status).toBe("draft");
    expect(pauseSurveyCreativeRecords).toHaveBeenCalledOnce();
    expect(pauseSurveyCreativeRecords).toHaveBeenCalledWith(
      expect.anything(),
      APP_SURVEY_ID,
      WORKSPACE_ID,
      expect.any(Date)
    );
    // The survey-side lock order: the survey first, then the creatives' rows.
    expect(vi.mocked(lockDestinationSurvey).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(pauseSurveyCreativeRecords).mock.invocationCallOrder[0]
    );
  });

  test("a survey with nothing to pause answers 200 with none paused", async () => {
    await created(feedbackButton({ status: "paused" }));

    const response = await pause();

    expect(response.status).toBe(200);
    expect((await readJson(response)).data).toEqual({ paused: 0, creativeIds: [] });
  });

  test("audits each paused creative as a status update by the caller, and not the request itself", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));
    const log = auditLog();

    await pause(APP_SURVEY_ID, { authentication: SESSION, auditLog: log });

    expect(queueV3AuditLog).toHaveBeenCalledOnce();
    expect(queueV3AuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "updated",
        targetType: "creative",
        targetId: id,
        userId: USER_ID,
        organizationId: ORGANIZATION_ID,
        status: "success",
        oldObject: { status: "inProgress" },
        newObject: { status: "paused" },
      }),
      "req_1",
      expect.anything()
    );
    expect(skipV3AuditLog).toHaveBeenCalledWith(log);
  });

  test.each([
    ["unknown", UNKNOWN_ID],
    ["in another workspace", FOREIGN_SURVEY_ID],
  ])("an %s survey answers the same 403 as an unknown id, and pauses nothing", async (_kind, surveyId) => {
    const response = await pause(surveyId);

    expect(response.status).toBe(403);
    expect((await readJson(response)).code).toBe("forbidden");
    expect(pauseSurveyCreativeRecords).not.toHaveBeenCalled();
  });

  test("needs read/write access to the workspace: a read-only member is refused", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));
    grantReadOnlyAccess();

    const response = await pause();

    expect(response.status).toBe(403);
    expect(store.get(id)?.status).toBe("inProgress");
    expect(pauseSurveyCreativeRecords).not.toHaveBeenCalled();
  });

  test("is refused when Creatives is not available, and pauses nothing", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));
    vi.mocked(getCreativesAccess).mockResolvedValue("none");

    const response = await pause();

    expect(response.status).toBe(403);
    expect((await readJson(response)).code).toBe("creatives_not_entitled");
    expect(store.get(id)?.status).toBe("inProgress");
  });
});

describe("the licence gate (ENG-6602)", () => {
  // Pausing and closing are PATCHes too, run separately: neither gets past the gate without Creatives.
  type TGateCase = TCreativesOperation | "pause" | "close";

  /** Every operation, on one published creative of the workspace (list and create on the workspace). */
  const runOperation: Record<TGateCase, (id: string) => Promise<Response>> = {
    list: () =>
      listV3Creatives({ ...base, searchParams: new URLSearchParams(`workspaceId=${WORKSPACE_ID}`) }),
    get: (id) => getV3Creative({ ...base, creativeId: id }),
    stats: (id) => getV3CreativeStats({ ...base, creativeId: id, query: ZV3CreativeStatsQuery.parse({}) }),
    create: () => createV3Creative({ ...base, body: feedbackButton() }),
    update: (id) => patchV3Creative({ ...base, creativeId: id, body: patch({ name: "Renamed" }) }),
    pause: (id) => patchV3Creative({ ...base, creativeId: id, body: patch({ status: "paused" }) }),
    close: (id) => patchV3Creative({ ...base, creativeId: id, body: patch({ status: "completed" }) }),
    delete: (id) => deleteV3Creative({ ...base, creativeId: id }),
    archive: (id) => archiveV3Creative({ ...base, creativeId: id }),
    restore: (id) => restoreV3Creative({ ...base, creativeId: id }),
    duplicate: (id) => duplicateV3Creative({ ...base, creativeId: id }),
  };
  const SUCCESS_STATUS: Record<TGateCase, number> = {
    list: 200,
    get: 200,
    stats: 200,
    create: 201,
    update: 200,
    pause: 200,
    close: 200,
    delete: 204,
    archive: 200,
    restore: 200,
    duplicate: 201,
  };
  const OPERATIONS = Object.keys(SUCCESS_STATUS) as TGateCase[];

  const publishedCreative = async (): Promise<string> =>
    (await created(feedbackButton({ status: "inProgress" }))).id;

  const withAccess = (access: TCreativesAccess) => vi.mocked(getCreativesAccess).mockResolvedValue(access);

  const expectNotEntitled = async (response: Response, detail: RegExp) => {
    expect(response.status).toBe(403);
    expect(await readJson(response)).toMatchObject({
      title: "Forbidden",
      status: 403,
      code: "creatives_not_entitled",
      detail: expect.stringMatching(detail),
    });
  };

  test("with the licence, every operation works as before", async () => {
    for (const operation of OPERATIONS) {
      const id = await publishedCreative();
      const response = await runOperation[operation](id);
      expect({ operation, status: response.status }).toEqual({
        operation,
        status: SUCCESS_STATUS[operation],
      });
    }
  });

  // No wind-down (ENG-7847): without Creatives a workspace that still has some can't read, pause, close
  // or delete them either. Nothing is deleted, so they come back with the licence.
  test("without it, every operation is refused and nothing is written", async () => {
    for (const operation of OPERATIONS) {
      const id = await publishedCreative();
      const before = structuredClone(store.get(id));
      withAccess("none");

      await expectNotEntitled(
        await runOperation[operation](id),
        /^Creatives is not available on this instance$/
      );
      expect(store.get(id)).toEqual(before);
      withAccess("full");
    }
    expect(store.size).toBe(OPERATIONS.length);
  });

  test("is decided for the creative's own workspace and organization", async () => {
    const id = await publishedCreative();
    vi.mocked(getCreativesAccess).mockClear();

    await getV3Creative({ ...base, creativeId: id });

    expect(getCreativesAccess).toHaveBeenCalledWith({
      organizationId: ORGANIZATION_ID,
      workspaceId: WORKSPACE_ID,
    });
  });

  test("comes after the caller's own access, so it says nothing about creatives the caller can't see", async () => {
    const id = await publishedCreative();
    withAccess("none");
    vi.mocked(getCreativesAccess).mockClear();

    const unknown = await getV3Creative({ ...base, creativeId: UNKNOWN_ID });
    expect(unknown.status).toBe(403);
    expect((await readJson(unknown)).code).toBe("forbidden");

    vi.mocked(requireV3WorkspaceAccess).mockImplementation(() =>
      Promise.resolve(Response.json({ code: "forbidden" }, { status: 403 }))
    );
    for (const operation of ["get", "list", "create"] as const) {
      const response = await runOperation[operation](id);
      expect(response.status).toBe(403);
      expect((await readJson(response)).code).toBe("forbidden");
    }
    expect(getCreativesAccess).not.toHaveBeenCalled();
  });
});

// ---- Pop-ups: the third creative type, through the same operations. ----

const UPLOAD_URL = `/storage/${WORKSPACE_ID}/public/hero--fid--abc.png`;

const DEFAULT_POPUP_STYLING_INPUT = {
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
};

const section = (items: unknown[], extra: Record<string, unknown> = {}) => ({
  id: `section-${Math.random().toString(36).slice(2, 8)}`,
  background: { type: "none" },
  contentPosition: "middle",
  contentBackground: null,
  items,
  ...extra,
});
const headline = (text = "Join our beta", id = "headline-1") => ({
  id,
  type: "headline",
  text: { "en-US": text },
});
const surveyItem = (surveyId: string | null = APP_SURVEY_ID) => ({
  id: "survey-1",
  type: "survey",
  surveyId,
});
const buttonItem = (label = "Sign up") => ({ id: "button-1", type: "button", label: { "en-US": label } });
const imageItem = (url: string | null, source = "upload") => ({
  id: "image-1",
  type: "image",
  source,
  url,
  width: "medium",
  alt: null,
});

const popup = (overrides: Record<string, unknown> = {}): TV3CreateCreativeBody =>
  ZV3CreateCreativeBody.parse({
    workspaceId: WORKSPACE_ID,
    name: "Beta pop-up",
    type: "popup",
    ...overrides,
  });
const popupContent = (...items: unknown[]) => ({
  content: { accessibleName: null, sections: [section(items)] },
});

const stored = (id: string) => {
  const record = store.get(id);
  if (!record) throw new Error(`No creative ${id} is stored`);
  return record;
};

describe("Pop-ups", () => {
  test("a create without content or styling is a draft with one empty Section and the Workspace default kit", async () => {
    const data = await created(popup());

    expect(data).toMatchObject({ type: "popup", status: "draft", displayStatus: "draft", destination: null });
    expect(data.content).toEqual({
      accessibleName: null,
      sections: [
        {
          id: "section-1",
          background: { type: "none" },
          contentPosition: "middle",
          contentBackground: null,
          items: [],
        },
      ],
    });
    expect(data.styling).toMatchObject({ brandKitId: DEFAULT_KIT_ID, width: 480, overlay: "dark" });
    expect(data.distribution.delaySeconds).toBe(0);
    expect(stored(data.id).brandKitId).toBe(DEFAULT_KIT_ID);
  });

  test("a surveyName sent back with a write is accepted and ignored", async () => {
    const data = await created(popup(popupContent(headline(), { ...surveyItem(), surveyName: "Renamed" })));

    expect(JSON.stringify(stored(data.id).content)).not.toContain("Renamed");
    expect(asPopup(data).content.sections[0].items[1]).toEqual({
      ...surveyItem(),
      surveyName: "Site feedback",
    });
  });

  test("the survey of a Survey item and the kit live in their columns, and read back where the API puts them", async () => {
    const data = await created(popup(popupContent(headline(), surveyItem())));

    const record = stored(data.id);
    expect(record.surveyId).toBe(APP_SURVEY_ID);
    expect(record.brandKitId).toBe(DEFAULT_KIT_ID);
    expect(JSON.stringify(record.content)).not.toContain(APP_SURVEY_ID);
    expect(JSON.stringify(record.styling)).not.toContain("brandKitId");

    const read = asPopup(await readCreative(await getV3Creative({ ...base, creativeId: data.id })));
    // The read names the survey (read-only `surveyName`); the stored JSON holds neither.
    expect(read.content.sections[0].items[1]).toEqual({ ...surveyItem(), surveyName: "Site feedback" });
    expect(JSON.stringify(record.content)).not.toContain("Site feedback");
    expect(read.styling.brandKitId).toBe(DEFAULT_KIT_ID);
    expect(read.destination).toBeNull();
  });

  test("a Survey item and a Button in one Pop-up are refused", async () => {
    const response = await createV3Creative({
      ...base,
      body: popup(popupContent(surveyItem(), buttonItem())),
    });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toContain("content.sections[0].items[1]");
  });

  test("a second Survey item or a second Button is refused", async () => {
    const twoButtons = await createV3Creative({
      ...base,
      body: popup(popupContent(buttonItem(), { ...buttonItem(), id: "button-2" })),
    });
    expect(twoButtons.status).toBe(422);
    expect(await invalidParamNames(twoButtons)).toEqual(["content.sections[0].items[1]"]);
  });

  test("Section and item ids are unique in the Pop-up", async () => {
    const response = await createV3Creative({
      ...base,
      body: popup(popupContent(headline("One", "same"), headline("Two", "same"))),
    });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["content.sections[0].items[1].id"]);
  });

  test("a Text holds at most 2000 characters per language across its runs", async () => {
    const text = (length: number) => ({
      id: "text-1",
      type: "text",
      text: { "en-US": [{ text: "a".repeat(1000) }, { text: "b".repeat(length - 1000) }] },
    });

    expect((await createV3Creative({ ...base, body: popup(popupContent(text(2000))) })).status).toBe(201);
    const over = await createV3Creative({ ...base, body: popup(popupContent(text(2001))) });
    expect(over.status).toBe(422);
    const problem = await firstInvalidParam(over);
    expect(problem.name).toBe("content.sections[0].items[0].text.en-US");
    expect(problem.reason).toContain("2000");
  });

  test.each([
    ["an external URL", "https://images.example.com/hero.png"],
    ["a data: URL", "data:image/png;base64,iVBORw0KGgo="],
    ["another workspace's upload", `/storage/${OTHER_WORKSPACE_ID}/public/hero.png`],
    ["a private upload", `/storage/${WORKSPACE_ID}/private/hero.png`],
    ["this workspace's upload on another host", `https://evil.example${UPLOAD_URL}`],
    [
      "a path that climbs into another workspace",
      `/storage/${WORKSPACE_ID}/public/../../${OTHER_WORKSPACE_ID}/public/x.png`,
    ],
    ["an encoded climb", `/storage/${WORKSPACE_ID}/public/%2e%2e/%2e%2e/${OTHER_WORKSPACE_ID}/public/x.png`],
    ["a backslash climb", `/storage/${WORKSPACE_ID}/public/..\\..\\${OTHER_WORKSPACE_ID}/public/x.png`],
  ])("an Image whose url is %s is refused", async (_case, url) => {
    const response = await createV3Creative({ ...base, body: popup(popupContent(imageItem(url))) });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["content.sections[0].items[0].url"]);
  });

  test("an Image or Section photo uploaded to this workspace is accepted, relative or on this instance", async () => {
    const photo = section([imageItem(`https://app.formbricks.test${UPLOAD_URL}`)], {
      background: { type: "photo", url: UPLOAD_URL },
    });
    const response = await createV3Creative({
      ...base,
      body: popup({ content: { accessibleName: null, sections: [photo] } }),
    });

    expect(response.status).toBe(201);
  });

  test("a GIF upload is accepted by its bytes; a .gif whose bytes are something else is refused", async () => {
    const gifUrl = `/storage/${WORKSPACE_ID}/public/dot--fid--abc.gif`;
    const fakeGifUrl = `/storage/${WORKSPACE_ID}/public/evil--fid--abc.gif`;
    storedFileBytes.set("evil--fid--abc.gif", new TextEncoder().encode("<html><script>alert(1)</script>"));

    expect((await createV3Creative({ ...base, body: popup(popupContent(imageItem(gifUrl))) })).status).toBe(
      201
    );
    const refused = await createV3Creative({ ...base, body: popup(popupContent(imageItem(fakeGifUrl))) });
    expect(refused.status).toBe(422);
    const problem = await firstInvalidParam(refused);
    expect(problem.name).toBe("content.sections[0].items[0].url");
    expect(problem.reason).toContain("PNG, JPEG, WebP or GIF");
  });

  test("a file is read once: an unchanged upload isn't read again, another workspace's is never read", async () => {
    const created = await createV3Creative({ ...base, body: popup(popupContent(imageItem(UPLOAD_URL))) });
    const { id } = await readCreative(created);
    expect(vi.mocked(getFileStreamForDownload)).toHaveBeenCalledTimes(1);

    vi.mocked(getFileStreamForDownload).mockClear();
    const renamed = await patchV3Creative({ ...base, creativeId: id, body: patch({ name: "Renamed" }) });
    expect(renamed.status).toBe(200);
    expect(vi.mocked(getFileStreamForDownload)).not.toHaveBeenCalled();

    const foreign = `/storage/${OTHER_WORKSPACE_ID}/public/hero--fid--abc.png`;
    const refused = await createV3Creative({ ...base, body: popup(popupContent(imageItem(foreign))) });
    expect(refused.status).toBe(422);
    expect(vi.mocked(getFileStreamForDownload)).not.toHaveBeenCalled();
  });

  test("a missing file is refused, but storage failing fails the write instead of refusing the file", async () => {
    vi.mocked(getFileStreamForDownload).mockResolvedValueOnce({
      ok: false,
      error: { code: StorageErrorCode.FileNotFoundError },
    });
    const missing = await createV3Creative({ ...base, body: popup(popupContent(imageItem(UPLOAD_URL))) });
    expect(missing.status).toBe(422);

    vi.mocked(getFileStreamForDownload).mockResolvedValueOnce({
      ok: false,
      error: { code: StorageErrorCode.Unknown },
    });
    const failing = await createV3Creative({ ...base, body: popup(popupContent(imageItem(UPLOAD_URL))) });
    // A transient storage outage: 502, as v3 answers one, nothing written.
    expect(failing.status).toBe(502);
    expect(await readJson(failing)).toMatchObject({ code: "bad_gateway" });
    // A server fault, logged at error by name and frames, never by message (CODING_STANDARDS "Errors").
    expect(mockLog.error).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 502,
        errName: "PopupUploadReadError",
        storageErrorCode: StorageErrorCode.Unknown,
      }),
      "Creative uploads could not be read"
    );
    expect(JSON.stringify(mockLog.error.mock.calls)).not.toContain("Storage could not read the upload");
  });

  test("a file over 5 MB is refused, whatever upload path it came from", async () => {
    vi.mocked(getFileStreamForDownload).mockResolvedValueOnce({
      ok: true,
      data: {
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(PNG_HEAD);
            controller.close();
          },
        }),
        contentType: "image/png",
        contentLength: 5_000_001,
      },
    });
    const refused = await createV3Creative({ ...base, body: popup(popupContent(imageItem(UPLOAD_URL))) });

    expect(refused.status).toBe(422);
    const problem = await firstInvalidParam(refused);
    expect(problem).toMatchObject({ name: "content.sections[0].items[0].url", code: "invalid_reference" });
    expect(problem.reason).toContain("5 MB");
  });

  test("a brand kit logo Image has no url of its own", async () => {
    const response = await createV3Creative({
      ...base,
      body: popup(popupContent(imageItem(UPLOAD_URL, "brandKitLogo"))),
    });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["content.sections[0].items[0].url"]);
  });

  test("the Survey item holds an Intercept survey of the workspace that a creative may open", async () => {
    for (const surveyId of [LINK_SURVEY_ID, RESTRICTED_SURVEY_ID, FOREIGN_SURVEY_ID]) {
      const response = await createV3Creative({ ...base, body: popup(popupContent(surveyItem(surveyId))) });
      expect(response.status).toBe(422);
      expect(await invalidParamNames(response)).toEqual(["content.sections[0].items[0].surveyId"]);
    }
  });

  test("the kit must be available in the workspace", async () => {
    for (const brandKitId of [UNAVAILABLE_KIT_ID, UNKNOWN_ID]) {
      const response = await createV3Creative({
        ...base,
        body: popup({ styling: { ...DEFAULT_POPUP_STYLING_INPUT, brandKitId } }),
      });
      expect(response.status).toBe(422);
      expect(await invalidParamNames(response)).toEqual(["styling.brandKitId"]);
    }
  });

  test("the kit never changes unless a write names it: a styling sent without one keeps it", async () => {
    const data = await created(
      popup({ styling: { ...DEFAULT_POPUP_STYLING_INPUT, brandKitId: OTHER_KIT_ID } })
    );
    // The Workspace default kit is DEFAULT_KIT_ID throughout: switching it later moves nothing either.
    const response = await patchV3Creative({
      ...base,
      creativeId: data.id,
      body: patch({ styling: { ...DEFAULT_POPUP_STYLING_INPUT, width: 600 } }),
    });

    expect(response.status).toBe(200);
    const { styling } = await readCreative(response);
    expect(styling).toMatchObject({ brandKitId: OTHER_KIT_ID, width: 600 });
    expect(stored(data.id).brandKitId).toBe(OTHER_KIT_ID);
  });

  test("the caller must be allowed to use the kit it names or the create defaults to", async () => {
    await created(popup());
    expect(assertBrandKitUsable).toHaveBeenLastCalledWith({
      actor: { type: "apiKey", id: "clak1234567890123456789012" },
      brandKitId: DEFAULT_KIT_ID,
      workspaceId: WORKSPACE_ID,
    });

    vi.mocked(assertBrandKitUsable).mockRejectedValueOnce(
      new BrandKitNotUsableError("not_available", OTHER_KIT_ID)
    );
    const refused = await createV3Creative({
      ...base,
      body: popup({ styling: { ...DEFAULT_POPUP_STYLING_INPUT, brandKitId: OTHER_KIT_ID } }),
    });
    expect(refused.status).toBe(422);
    expect(await invalidParamNames(refused)).toEqual(["styling.brandKitId"]);
    expect(store.size).toBe(1);
  });

  test("a patch checks only a kit it changes", async () => {
    const data = await created(popup());
    vi.mocked(assertBrandKitUsable).mockClear();

    await patchV3Creative({
      ...base,
      creativeId: data.id,
      body: patch({ styling: { ...DEFAULT_POPUP_STYLING_INPUT, brandKitId: DEFAULT_KIT_ID, width: 500 } }),
    });
    expect(assertBrandKitUsable).not.toHaveBeenCalled();

    vi.mocked(assertBrandKitUsable).mockRejectedValueOnce(
      new BrandKitNotUsableError("not_found", OTHER_KIT_ID)
    );
    const refused = await patchV3Creative({
      ...base,
      creativeId: data.id,
      body: patch({ styling: { ...DEFAULT_POPUP_STYLING_INPUT, brandKitId: OTHER_KIT_ID } }),
    });
    expect(refused.status).toBe(422);
    expect(assertBrandKitUsable).toHaveBeenCalledWith(expect.objectContaining({ brandKitId: OTHER_KIT_ID }));
    expect(stored(data.id).brandKitId).toBe(DEFAULT_KIT_ID);
  });

  test("a survey moving from the Button to the Survey item is checked again as a held survey", async () => {
    // A link survey may be a Button's Destination, but a Pop-up holds Intercept surveys only.
    const data = await created(
      popup({
        ...popupContent(headline(), buttonItem()),
        destination: { type: "survey", surveyId: LINK_SURVEY_ID },
      })
    );

    const swapped = await patchV3Creative({
      ...base,
      creativeId: data.id,
      body: patch({ ...popupContent(headline(), surveyItem(LINK_SURVEY_ID)), destination: null }),
    });

    expect(swapped.status).toBe(422);
    expect(await invalidParamNames(swapped)).toEqual(["content.sections[0].items[1].surveyId"]);
  });

  test("a Pop-up with a Survey item, or without a Button, opens nothing", async () => {
    const withSurvey = await createV3Creative({
      ...base,
      body: popup({
        ...popupContent(surveyItem()),
        destination: { type: "link", url: "https://example.com" },
      }),
    });
    const withoutButton = await createV3Creative({
      ...base,
      body: popup({ ...popupContent(headline()), destination: { type: "link", url: "https://example.com" } }),
    });

    expect(withSurvey.status).toBe(422);
    expect(await invalidParamNames(withSurvey)).toEqual(["destination"]);
    expect(withoutButton.status).toBe(422);
    expect(await invalidParamNames(withoutButton)).toEqual(["destination"]);
  });

  test("a Pop-up's Button opens a survey or a link, which reads as its Destination", async () => {
    const data = await created(
      popup({
        ...popupContent(headline(), buttonItem()),
        destination: { type: "survey", surveyId: APP_SURVEY_ID },
      })
    );

    expect(data.destination).toMatchObject({ type: "survey", surveyId: APP_SURVEY_ID, opensAs: "popup" });
    expect(stored(data.id).surveyId).toBe(APP_SURVEY_ID);
  });

  test("publishing needs a content item, a name for the dialog, a survey for the Survey item, and a label and a Destination for the Button", async () => {
    const empty = await createV3Creative({ ...base, body: popup({ status: "inProgress" }) });
    expect(empty.status).toBe(422);
    expect(await invalidParamNames(empty)).toEqual(["content.sections", "content.accessibleName.en-US"]);

    const unnamed = await createV3Creative({
      ...base,
      body: popup({ status: "inProgress", ...popupContent(surveyItem(null)) }),
    });
    expect(unnamed.status).toBe(422);
    expect(await invalidParamNames(unnamed)).toEqual([
      "content.sections[0].items[0].surveyId",
      "content.accessibleName.en-US",
    ]);

    const button = await createV3Creative({
      ...base,
      body: popup({ status: "inProgress", ...popupContent(headline(), buttonItem(" "), imageItem(null)) }),
    });
    expect(button.status).toBe(422);
    expect(await invalidParamNames(button)).toEqual([
      "destination",
      "content.sections[0].items[1].label.en-US",
      "content.sections[0].items[2].url",
    ]);
  });

  test("a default-language accessible name names the dialog in place of a Headline", async () => {
    const data = await created(
      popup({
        status: "inProgress",
        content: { accessibleName: { "en-US": "Beta" }, sections: [section([surveyItem()])] },
      })
    );

    expect(data.displayStatus).toBe("active");
  });

  test("a delay and Only when a creative opens it are for Pop-ups only", async () => {
    const distribution = (extra: Record<string, unknown>) => ({
      distribution: { showOn: "pageView", triggers: [], conditions: null, displayPercentage: null, ...extra },
    });
    const delayed = await created(popup(distribution({ delaySeconds: 5 })));
    expect(delayed.distribution.delaySeconds).toBe(5);
    expect(stored(delayed.id).delaySeconds).toBe(5);

    const bannerDelay = await createV3Creative({ ...base, body: banner(distribution({ delaySeconds: 5 })) });
    expect(await invalidParamNames(bannerDelay)).toEqual(["distribution.delaySeconds"]);

    const bannerOnCreative = await createV3Creative({
      ...base,
      body: banner(distribution({ showOn: "creative" })),
    });
    expect(await invalidParamNames(bannerOnCreative)).toEqual(["distribution.showOn"]);

    const onCreative = await createV3Creative({
      ...base,
      body: popup(
        distribution({ showOn: "creative", triggers: [{ actionClassId: ACTION_CLASS_ID }], delaySeconds: 3 })
      ),
    });
    expect(await invalidParamNames(onCreative)).toEqual([
      "distribution.triggers",
      "distribution.delaySeconds",
    ]);
  });

  test("duplicate, archive and restore work for a Pop-up, keeping its kit and its survey", async () => {
    const data = await created(popup(popupContent(headline(), surveyItem())));

    const copy = asPopup(await readCreative(await duplicateV3Creative({ ...base, creativeId: data.id })));
    expect(copy).toMatchObject({ type: "popup", status: "draft", styling: { brandKitId: DEFAULT_KIT_ID } });
    expect(copy.content.sections[0].items[1]).toEqual({ ...surveyItem(), surveyName: "Site feedback" });

    expect((await archiveV3Creative({ ...base, creativeId: data.id })).status).toBe(200);
    const restored = asPopup(await readCreative(await restoreV3Creative({ ...base, creativeId: data.id })));
    expect(restored.content.sections[0].items[1]).toEqual({ ...surveyItem(), surveyName: "Site feedback" });
    expect(stored(data.id).surveyId).toBe(APP_SURVEY_ID);
  });
});

describe("creatives that open a Pop-up", () => {
  const opener = (popupId: string, overrides: Record<string, unknown> = {}) =>
    banner({
      content: {
        message: { "en-US": [{ text: "Join the beta" }] },
        button: { label: { "en-US": "Sign up" } },
        dismissible: true,
        accessibleName: null,
      },
      destination: { type: "popup", popupId },
      ...overrides,
    });
  const livePopup = () => created(popup({ status: "inProgress", ...popupContent(headline(), surveyItem()) }));

  test("a banner opens a Pop-up of its workspace, named in its Destination, and stores it in its column", async () => {
    const target = await livePopup();
    const data = await created(opener(target.id, { status: "inProgress" }));

    expect(data.destination).toEqual({
      type: "popup",
      popupId: target.id,
      popupName: "Beta pop-up",
      popupDisplayStatus: "active",
    });
    expect(data.displayStatus).toBe("active");
    expect(stored(data.id)).toMatchObject({ popupId: target.id, surveyId: null, linkUrl: null });
  });

  test("it is paused with its Pop-up while the Pop-up isn't active", async () => {
    const target = await created(popup(popupContent(headline(), surveyItem())));
    const data = await created(opener(target.id, { status: "inProgress" }));

    expect(data).toMatchObject({ displayStatus: "paused", displayStatusReason: "popupNotActive" });
    // The Pop-up's own status, so the editor's Save rule knows it whatever the opener's reason is.
    expect(data.destination).toMatchObject({ popupDisplayStatus: "draft" });
  });

  test("the target is a Pop-up of the workspace, not archived, and not the creative itself", async () => {
    const notPopup = await created(banner());
    const archived = await livePopup();
    await archiveV3Creative({ ...base, creativeId: archived.id });

    for (const popupId of [notPopup.id, archived.id, UNKNOWN_ID]) {
      const response = await createV3Creative({ ...base, body: opener(popupId) });
      expect(response.status).toBe(422);
      expect(await invalidParamNames(response)).toEqual(["destination.popupId"]);
    }

    const self = await patchV3Creative({
      ...base,
      creativeId: notPopup.id,
      body: patch({ destination: { type: "popup", popupId: notPopup.id } }),
    });
    expect(self.status).toBe(422);
  });

  test("a duplicate or a restore of an opener whose Pop-up is archived opens nothing", async () => {
    const target = await livePopup();
    const live = await created(opener(target.id));
    await archiveV3Creative({ ...base, creativeId: live.id });
    await archiveV3Creative({ ...base, creativeId: target.id });

    const copy = await readCreative(await duplicateV3Creative({ ...base, creativeId: live.id }));
    expect(copy.destination).toBeNull();
    expect(stored(copy.id).popupId).toBeNull();

    const restored = await readCreative(await restoreV3Creative({ ...base, creativeId: live.id }));
    expect(restored).toMatchObject({ status: "draft", destination: null });
    expect(stored(live.id).popupId).toBeNull();
  });

  test("a Pop-up's own Button never opens a Pop-up", async () => {
    const target = await livePopup();
    const response = await createV3Creative({
      ...base,
      body: popup({ ...popupContent(buttonItem()), destination: { type: "popup", popupId: target.id } }),
    });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["destination.type"]);
  });

  test("deleting a Pop-up a creative opens is refused, naming it; archived openers are unlinked", async () => {
    const target = await livePopup();
    const live = await created(opener(target.id));

    const refused = await deleteV3Creative({ ...base, creativeId: target.id });
    expect(refused.status).toBe(409);
    const problem = await readJson(refused);
    expect(problem.code).toBe("popup_has_linked_creatives");
    expect(problem.details?.creatives).toEqual([{ id: live.id, name: live.name }]);
    expect(store.has(target.id)).toBe(true);

    await archiveV3Creative({ ...base, creativeId: live.id });
    expect((await deleteV3Creative({ ...base, creativeId: target.id })).status).toBe(204);
    expect(store.has(target.id)).toBe(false);
    expect(stored(live.id).popupId).toBeNull();
  });
});
