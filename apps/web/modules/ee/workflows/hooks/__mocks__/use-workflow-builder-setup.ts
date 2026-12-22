import { renderHook } from "@testing-library/react";
import { Provider, createStore } from "jotai";
import { type ReactNode, createElement } from "react";
import { afterEach, beforeEach, vi } from "vitest";
import type { TWorkflowResource } from "@formbricks/workflows";
import { useWorkflowBuilder } from "../use-workflow-builder";

// What a dropped connection actually throws — the string this must never put in front of a user.
export const offlineError = () => new TypeError("NetworkError when attempting to fetch resource.");

const { toastSuccess, toastError } = vi.hoisted(() => ({
  toastSuccess: vi.fn<(msg: string) => void>(),
  toastError: vi.fn<(msg: string) => void>(),
}));
vi.mock("react-hot-toast", () => ({
  default: { success: toastSuccess, error: toastError },
}));
vi.mock("react-i18next", () => {
  // Stable across renders: the load effect depends on `t`, and a per-render identity would
  // re-fetch + re-hydrate on every render, wiping the dirty draft the autosave tests rely on.
  const translation = { t: (key: string) => key };
  return { useTranslation: () => translation };
});

export const routerRefresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: routerRefresh }),
}));

const { getWorkflow, updateWorkflow, enableWorkflow, disableWorkflow, archiveWorkflow, unarchiveWorkflow } =
  vi.hoisted(() => ({
    getWorkflow: vi.fn<typeof import("../../lib/api-client").getWorkflow>(),
    updateWorkflow: vi.fn<typeof import("../../lib/api-client").updateWorkflow>(),
    enableWorkflow: vi.fn<typeof import("../../lib/api-client").enableWorkflow>(),
    disableWorkflow: vi.fn<typeof import("../../lib/api-client").disableWorkflow>(),
    archiveWorkflow: vi.fn<typeof import("../../lib/api-client").archiveWorkflow>(),
    unarchiveWorkflow: vi.fn<typeof import("../../lib/api-client").unarchiveWorkflow>(),
  }));
vi.mock("@/modules/ee/workflows/lib/api-client", () => ({
  // Real value, not a stub: the deferred-flush hard stop is derived from it, and an undefined here
  // would make that setTimeout fire immediately and cancel the wait under test.
  MUTATION_TIMEOUT_MS: 15_000,
  getWorkflow,
  updateWorkflow,
  enableWorkflow,
  disableWorkflow,
  archiveWorkflow,
  unarchiveWorkflow,
}));

// The real window is 2 s. The autosave tests wait it out many times, on real timers, so they run
// with a shorter one: every wait below is derived from it, so the order of events is unchanged.
const { AUTOSAVE_DELAY_MS } = vi.hoisted(() => ({ AUTOSAVE_DELAY_MS: 250 }));
export const SETTLE_PAST_WINDOW_MS = AUTOSAVE_DELAY_MS * 2;
vi.mock("@/modules/ee/workflows/lib/constants", () => ({ WORKFLOW_AUTOSAVE_DELAY_MS: AUTOSAVE_DELAY_MS }));

vi.mock("@/modules/ee/workflows/lib/definition-to-flow", () => ({
  workflowDefinitionToFlowNodes: () => [],
}));

const trackWorkflowEvent = vi.hoisted(() => vi.fn<typeof import("../../lib/analytics").trackWorkflowEvent>());
vi.mock("@/modules/ee/workflows/lib/analytics", () => ({
  trackWorkflowEvent,
}));

// safeParse mimics real zod normalization: it returns a REBUILT object (defaults applied, keys in
// schema order), never the input reference. The autosave dirty-tracking must stay immune to that —
// see "a normalizing schema parse..." below.
vi.mock("@formbricks/workflows", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@formbricks/workflows")>()),
  ZWorkflowDefinitionInput: {
    safeParse: (value: unknown) => ({
      success: true,
      data: { schemaVersion: 1, ...(value as Record<string, unknown>) },
    }),
  },
}));

export const apiWorkflow = {
  id: "wf-api",
  name: "From API",
  description: "Desc",
  status: "draft",
  definition: { trigger: { id: "trigger-1" }, nodes: [], edges: [] },
} as unknown as TWorkflowResource;

// Pass `injectedStore` to simulate a remount: the real store lives in the (detail) layout, so it
// survives the editor page unmounting on an edit ↔ runs tab switch.
export const renderBuilder = (
  args: Parameters<typeof useWorkflowBuilder>[0],
  injectedStore?: ReturnType<typeof createStore>
) => {
  const store = injectedStore ?? createStore();
  const wrapper = ({ children }: { children: ReactNode }) => createElement(Provider, { store }, children);
  return { store, ...renderHook(() => useWorkflowBuilder(args), { wrapper }) };
};

beforeEach(() => {
  toastSuccess.mockClear();
  toastError.mockClear();
  routerRefresh.mockClear();
  getWorkflow.mockReset();
  updateWorkflow.mockReset();
  enableWorkflow.mockReset();
  disableWorkflow.mockReset();
  archiveWorkflow.mockReset();
  unarchiveWorkflow.mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
});

export {
  AUTOSAVE_DELAY_MS,
  archiveWorkflow,
  disableWorkflow,
  enableWorkflow,
  getWorkflow,
  toastError,
  toastSuccess,
  trackWorkflowEvent,
  unarchiveWorkflow,
  updateWorkflow,
};
