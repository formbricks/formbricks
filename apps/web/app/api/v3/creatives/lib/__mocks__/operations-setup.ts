import { assert, beforeEach, expect, vi } from "vitest";
import { zCreativeResource } from "@formbricks/api-v3-schemas";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { readJson } from "@/app/api/v3/lib/test-utils";
import type { TV3Authentication } from "@/app/api/v3/lib/types";
import { getCustomCssPlanAllowed } from "@/modules/custom-css/lib/access";
import { getCreativesAccess } from "@/modules/ee/creatives/lib/access";
import {
  type TCreativeRecord,
  type TCreativeWriteData,
  type TDestinationSurveyFacts,
} from "@/modules/ee/creatives/lib/repository";
import type {
  TCreativeDayDeviceCount,
  TCreativePageCount,
} from "@/modules/ee/creatives/lib/stats-repository";
import { createV3Creative } from "../operations";
import type { TV3CreateCreativeBody, TV3PatchCreativeBody } from "../schemas";
import { ZV3CreateCreativeBody, ZV3PatchCreativeBody } from "../schemas";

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
/** The logger mock, for tests that check what was logged (a hoisted variable can't be exported). */
export const getMockLog = () => mockLog;

export const WORKSPACE_ID = "clws1234567890123456789012";
export const OTHER_WORKSPACE_ID = "clwo1234567890123456789012";
export const ORGANIZATION_ID = "clor1234567890123456789012";
export const USER_ID = "clus1234567890123456789012";
export const APP_SURVEY_ID = "clsa1234567890123456789012";
export const LINK_SURVEY_ID = "clsl1234567890123456789012";
export const PAUSED_SURVEY_ID = "clsp1234567890123456789012";
export const RESTRICTED_SURVEY_ID = "clsr1234567890123456789012";
export const SINGLE_USE_SURVEY_ID = "clss1234567890123456789012";
export const PIN_SURVEY_ID = "clsn1234567890123456789012";
export const PENDING_SURVEY_ID = "clsv1234567890123456789012";
export const FOREIGN_SURVEY_ID = "clsf1234567890123456789012";
export const ACTION_CLASS_ID = "clac1234567890123456789012";
export const OTHER_ACTION_CLASS_ID = "clad1234567890123456789012";
export const UNKNOWN_ID = "clun1234567890123456789012";
export const DEFAULT_KIT_ID = "clbk1234567890123456789012";
export const OTHER_KIT_ID = "clbo1234567890123456789012";
export const UNAVAILABLE_KIT_ID = "clbu1234567890123456789012";

type TWorkspaceSurvey = TDestinationSurveyFacts & { workspaceId: string };

export const surveyFacts = (id: string, overrides: Partial<TWorkspaceSurvey> = {}): TWorkspaceSurvey => ({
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

export const SURVEYS = new Map(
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
export const store = new Map<string, TCreativeRecord>();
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

export const withRelations = (record: TCreativeRecord): TCreativeRecord => {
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
export const storedFileBytes = new Map<string, Uint8Array>();
export const PNG_HEAD = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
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
export const storedDeviceCounts: TStoredDeviceCount[] = [];
export const storedPageCounts: TStoredPageCount[] = [];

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

export const API_KEY: TV3Authentication = {
  type: "apiKey",
  apiKeyId: "clak1234567890123456789012",
  organizationId: ORGANIZATION_ID,
  organizationAccess: { accessControl: { read: true, write: true } },
  workspacePermissions: [],
} as unknown as TV3Authentication;
export const SESSION: TV3Authentication = { user: { id: USER_ID }, expires: "2099-01-01" };

export const base = { authentication: API_KEY, requestId: "req_1", instance: "/api/v3/creatives" };

const grantAccess = () =>
  vi.mocked(requireV3WorkspaceAccess).mockImplementation((_auth, workspaceId) =>
    Promise.resolve({
      workspaceId,
      organizationId: ORGANIZATION_ID,
    })
  );

export const grantReadOnlyAccess = () =>
  vi
    .mocked(requireV3WorkspaceAccess)
    .mockImplementation((_auth, _workspaceId, permission) =>
      Promise.resolve(
        permission === "read"
          ? { workspaceId: WORKSPACE_ID, organizationId: ORGANIZATION_ID }
          : Response.json({ code: "forbidden" }, { status: 403 })
      )
    );

export const feedbackButton = (overrides: Record<string, unknown> = {}): TV3CreateCreativeBody =>
  ZV3CreateCreativeBody.parse({
    workspaceId: WORKSPACE_ID,
    name: "Site feedback tab",
    type: "feedbackButton",
    content: { label: { "en-US": "Feedback" }, icon: "messageSquare" },
    destination: { type: "survey", surveyId: APP_SURVEY_ID },
    ...overrides,
  });

export const banner = (overrides: Record<string, unknown> = {}): TV3CreateCreativeBody =>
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

export const patch = (body: Record<string, unknown>): TV3PatchCreativeBody =>
  ZV3PatchCreativeBody.parse(body);

export const readCreative = async (response: Response) =>
  zCreativeResource.parse((await readJson(response)).data);

export const invalidParamNames = async (response: Response) => {
  const { invalid_params: params } = await readJson(response);
  assert.isDefined(params);
  return params.map(({ name }) => name);
};

export const firstInvalidParam = async (response: Response) => {
  const { invalid_params: params } = await readJson(response);
  assert.isDefined(params);
  return params[0];
};

/** Narrows a creative resource to a Pop-up, so a test can read its Sections. */
export const asPopup = (creative: Awaited<ReturnType<typeof readCreative>>) => {
  if (creative.type !== "popup") throw new Error(`Expected a Pop-up, got ${creative.type}`);
  return creative;
};

/** Creates a creative through the operation and returns its resource, checked against the contract. */
export const created = async (body: TV3CreateCreativeBody) => {
  const response = await createV3Creative({ ...base, body });
  expect(response.status).toBe(201);
  return readCreative(response);
};

export const hoursFromNow = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

beforeEach(() => {
  vi.clearAllMocks();
  store.clear();
  storedDeviceCounts.length = 0;
  storedPageCounts.length = 0;
  grantAccess();
  vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(true);
  vi.mocked(getCreativesAccess).mockResolvedValue("full");
});
