import { vi } from "vitest";

vi.mock("server-only", () => ({}));

/**
 * The list operation fingerprints its filters, and `vitestSetup.ts` mocks `createHash` globally to
 * return the literal "fake-hash" — calling `.update()` on which throws, so every list call would
 * answer 500 from the catch block rather than exercising anything. Restored for the same reason
 * `keyset-cursor.test.ts` restores it.
 */
vi.mock("node:crypto", async (importOriginal) => await importOriginal<typeof import("node:crypto")>());
vi.mock("crypto", async (importOriginal) => await importOriginal<typeof import("crypto")>());

const {
  mockRequireAccess,
  mockGetWorkspaceId,
  mockDelete,
  mockBatchDelete,
  mockKeysetPage,
  mockHydrate,
  mockCount,
  mockGetScoped,
  mockGetSurveys,
  mockListRefs,
  mockSetOutcome,
  mockDispatch,
  mockRefuse,
} = vi.hoisted(() => ({
  mockRequireAccess: vi.fn(),
  mockGetWorkspaceId: vi.fn(),
  mockDelete: vi.fn(),
  mockBatchDelete: vi.fn(),
  mockKeysetPage: vi.fn(),
  mockHydrate: vi.fn(),
  mockCount: vi.fn(),
  mockGetScoped: vi.fn(),
  mockGetSurveys: vi.fn(),
  mockListRefs: vi.fn(),
  mockSetOutcome: vi.fn(),
  mockDispatch: vi.fn(),
  mockRefuse: vi.fn((): Promise<Response | null> => Promise.resolve(null)),
}));

vi.mock("@/app/api/v3/lib/auth", () => ({ requireV3WorkspaceAccess: mockRequireAccess }));
vi.mock("@/app/api/v3/lib/operation-rate-limit", () => ({ applyV3OperationRateLimit: vi.fn() }));
vi.mock("../service", () => ({
  getResponseWorkspaceId: mockGetWorkspaceId,
  deleteScopedResponse: mockDelete,
  deleteScopedResponses: mockBatchDelete,
  listV3ResponseKeysetPage: mockKeysetPage,
  hydrateV3Responses: mockHydrate,
  countV3Responses: mockCount,
  getScopedV3Response: mockGetScoped,
  getV3ResponseSurveys: mockGetSurveys,
}));
/**
 * The write half is mocked out wholesale here: the suites using it cover the read and delete operations, and
 * loading `write-service` for real pulls in the BullMQ producer through `@/app/lib/pipelines`, which
 * does not load under the unit harness. The writes have their own suite.
 */
vi.mock("../write-service", () => ({
  getSurveyForV3Write: vi.fn(),
  createScopedResponse: vi.fn(),
  updateScopedResponse: vi.fn(),
  readbackV3Response: vi.fn(),
  dispatchV3ResponsePipeline: mockDispatch,
  listScopedResponseSurveyRefs: mockListRefs,
  setScopedResponsesOutcome: mockSetOutcome,
  normalizeV3Ttc: vi.fn(() => ({})),
}));
const { mockLogInfo } = vi.hoisted(() => ({ mockLogInfo: vi.fn() }));
vi.mock("@formbricks/logger", () => ({
  logger: { withContext: () => ({ warn: vi.fn(), error: vi.fn(), info: mockLogInfo }) },
}));

/**
 * The read timer is replaced by a recorder: what each operation *observes* about itself is asserted
 * here, and what the instruments do with it is `metrics.test.ts`'s subject.
 */
const { mockStartRead, mockReadDone, observations } = vi.hoisted(() => {
  const readObservations: Record<string, unknown>[] = [];
  const readDone = vi.fn((response: Response) => response);
  return {
    observations: readObservations,
    mockReadDone: readDone,
    mockStartRead: vi.fn((params: { operation: string }) => {
      const observation: Record<string, unknown> = { operation: params.operation };
      readObservations.push(observation);
      return { observation, done: readDone };
    }),
  };
});
vi.mock("../metrics", () => ({ startV3ResponsesRead: mockStartRead }));
// ENG-3282: the readiness marker is off in these tests — nothing is refused and the predicate is open.
// Plain functions, so the suites' mock resets cannot clear them.
vi.mock("../visibility", () => ({
  refuseUnlessV3SurveyVisible: mockRefuse,
  resolveV3ResponsesActorContext: () => Promise.resolve({ enforced: false, kind: "apiKey" }),
}));

export const params = {
  responseId: "clrsaaaaaaaaaaaaaaaaaaaa",
  authentication: { apiKeyId: "key_1", workspacePermissions: [] } as never,
  requestId: "req_1",
  instance: "/api/v3/responses/clrsaaaaaaaaaaaaaaaaaaaa",
};

export {
  mockBatchDelete,
  mockCount,
  mockDelete,
  mockDispatch,
  mockGetScoped,
  mockGetSurveys,
  mockGetWorkspaceId,
  mockHydrate,
  mockKeysetPage,
  mockListRefs,
  mockLogInfo,
  mockReadDone,
  mockRefuse,
  mockRequireAccess,
  mockSetOutcome,
  mockStartRead,
  observations,
};
