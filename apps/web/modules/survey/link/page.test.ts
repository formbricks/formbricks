import { beforeEach, describe, expect, test, vi } from "vitest";
import { findMatchingLocale, getAcceptedLanguages } from "@/lib/utils/locale";
import { renderSurvey } from "@/modules/survey/link/components/survey-renderer";
import { getResponseBySingleUseId } from "@/modules/survey/link/lib/data";
import { createDraftPreviewToken } from "@/modules/survey/link/lib/draft-preview-token";
import { getLinkPageEntry } from "@/modules/survey/link/lib/link-entry";
import { getLinkSurveyResponseCount } from "@/modules/survey/link/lib/response-count";
import { getWorkspaceContextForLinkSurvey } from "@/modules/survey/link/lib/workspace";
import { LinkSurveyPage } from "./page";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/constants", () => ({
  AUTH_SECRET: "test-secret-at-least-32-chars-long!!",
  ENCRYPTION_KEY: "0".repeat(32),
}));
vi.mock("next/navigation", () => ({ notFound: vi.fn() }));
const cookieNames = vi.hoisted(() => new Set<string>());
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers({ cookie: [...cookieNames].map((n) => `${n}=key`).join("; ") })),
}));
vi.mock("@/lib/getPublicUrl", () => ({ getPublicDomain: () => "https://surveys.example.com" }));
vi.mock("@/lib/utils/locale", () => ({ findMatchingLocale: vi.fn(), getAcceptedLanguages: vi.fn() }));
vi.mock("@/modules/survey/link/lib/response-count", () => ({ getLinkSurveyResponseCount: vi.fn() }));
vi.mock("@/modules/survey/link/components/survey-inactive", () => ({ SurveyInactive: vi.fn() }));
vi.mock("@/modules/survey/link/components/survey-renderer", () => ({ renderSurvey: vi.fn() }));
vi.mock("@/modules/survey/link/lib/data", () => ({ getResponseBySingleUseId: vi.fn() }));
vi.mock("@/modules/survey/link/lib/link-entry", () => ({ getLinkPageEntry: vi.fn() }));
vi.mock("@/modules/survey/link/lib/single-use-link", () => ({
  singleSearchParamValue: (value: unknown) => (typeof value === "string" ? value : undefined),
}));
vi.mock("@/modules/survey/link/lib/workspace", () => ({ getWorkspaceContextForLinkSurvey: vi.fn() }));
vi.mock("@/modules/survey/link/metadata", () => ({ getMetadataForLinkSurvey: vi.fn() }));

const surveyId = "clsurvey00000000000000000";

const allow = (survey: Record<string, unknown>, singleUseId?: string) =>
  vi.mocked(getLinkPageEntry).mockResolvedValue({
    decision: "allow",
    survey,
    distribution: { id: "surveylink000000000000001", surveyId, isSurveyLink: true },
    singleUseId,
    gates: { pin: false, verifyEmail: false, recaptcha: false },
  } as never);

describe("LinkSurveyPage single-use response handoff", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    allow(
      {
        id: surveyId,
        status: "inProgress",
        workspaceId: "workspace-1",
        welcomeCard: { showResponseCount: false },
      },
      "single-use-1"
    );
    vi.mocked(getResponseBySingleUseId).mockReturnValue(() =>
      Promise.resolve({
        id: "response-1",
        finished: false,
        data: { answer: "private answer" },
        createdAt: new Date("2026-01-01T00:00:00.000Z"),
      })
    );
    vi.mocked(getWorkspaceContextForLinkSurvey).mockResolvedValue({ workspace: {} } as never);
    vi.mocked(findMatchingLocale).mockResolvedValue("en-US");
    vi.mocked(getAcceptedLanguages).mockResolvedValue([]);
  });

  test("passes only response status to the PIN renderer and returns its output", async () => {
    const renderResult = { rendered: true };
    vi.mocked(renderSurvey).mockResolvedValue(renderResult as never);

    const result = await LinkSurveyPage({
      params: Promise.resolve({ surveyId }),
      searchParams: Promise.resolve({ suId: "single-use-1", suToken: "token" }),
    });

    expect(renderSurvey).toHaveBeenCalledWith(
      expect.objectContaining({ singleUseResponse: { id: "response-1", finished: false } })
    );
    expect(result).toBe(renderResult);
  });

  // ENG-3774: the count only depends on the survey, so it is read alongside the page's other reads
  // instead of after them.
  test("reads the response count in parallel with the page's other reads", async () => {
    allow({
      id: surveyId,
      status: "inProgress",
      workspaceId: "workspace-1",
      welcomeCard: { showResponseCount: true },
    });
    let releaseWorkspace: (value: never) => void = () => {};
    vi.mocked(getWorkspaceContextForLinkSurvey).mockReturnValue(
      new Promise((resolve) => {
        releaseWorkspace = resolve;
      })
    );
    vi.mocked(getLinkSurveyResponseCount).mockResolvedValue(42);

    const page = LinkSurveyPage({
      params: Promise.resolve({ surveyId }),
      searchParams: Promise.resolve({}),
    });
    await vi.waitFor(() => expect(getWorkspaceContextForLinkSurvey).toHaveBeenCalled());

    expect(getLinkSurveyResponseCount).toHaveBeenCalledWith(surveyId);

    releaseWorkspace({ workspace: {} } as never);
    await page;
    expect(renderSurvey).toHaveBeenCalledWith(expect.objectContaining({ responseCount: 42 }));
  });
});

describe("LinkSurveyPage preview of a draft distribution", () => {
  const draftId = "draft00000000000000000001";

  const open = async (searchParams: Record<string, string>, pauseReason = "draft") => {
    vi.mocked(getLinkPageEntry).mockResolvedValue({
      decision: "inactive",
      status: "paused",
      pauseReason,
      namesSurvey: true,
      survey: { id: surveyId, workspaceId: "workspace-1", pin: "1234", welcomeCard: {} },
      distribution: { id: draftId, surveyId, isSurveyLink: false },
    } as never);
    await LinkSurveyPage({
      params: Promise.resolve({ surveyId: draftId }),
      searchParams: Promise.resolve(searchParams),
    });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getWorkspaceContextForLinkSurvey).mockResolvedValue({ workspace: {} } as never);
  });

  test("shows the survey without its PIN to a preview with the draft's token", async () => {
    await open({ preview: "true", previewToken: createDraftPreviewToken(draftId) });

    expect(renderSurvey).toHaveBeenCalledWith(
      expect.objectContaining({ isPreview: true, survey: expect.objectContaining({ pin: null }) })
    );
  });

  test("stays closed without a valid token, outside a preview, and when it isn't a draft", async () => {
    const previewToken = createDraftPreviewToken(draftId);

    await open({ preview: "true" });
    await open({ preview: "true", previewToken: createDraftPreviewToken(surveyId) });
    // Outside a preview the survey would store responses.
    await open({ previewToken });
    await open({ preview: "true", previewToken }, "paused");

    expect(renderSurvey).not.toHaveBeenCalled();
  });
});

// ADR 0124: only a browser that holds a key for this link makes the extra call for its earlier answers.
describe("LinkSurveyPage with an unfinished response in this browser", () => {
  const distributionId = "distribution0000000000001";
  const open = async ({
    enabled = true,
    singleUseId,
    searchParams = {},
  }: { enabled?: boolean; singleUseId?: string; searchParams?: Record<string, string> } = {}) => {
    vi.mocked(getLinkPageEntry).mockResolvedValue({
      decision: "allow",
      survey: { id: surveyId, status: "inProgress", workspaceId: "workspace-1", welcomeCard: {} },
      distribution: {
        id: distributionId,
        surveyId,
        isSurveyLink: true,
        finishLater: { enabled, duration: "1w" },
      },
      singleUseId,
      gates: { pin: false, verifyEmail: false, recaptcha: false },
    } as never);
    await LinkSurveyPage({
      params: Promise.resolve({ surveyId }),
      searchParams: Promise.resolve(searchParams),
    });
    return vi.mocked(renderSurvey).mock.lastCall?.[0].mayContinue;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    cookieNames.clear();
    vi.mocked(getWorkspaceContextForLinkSurvey).mockResolvedValue({ workspace: {} } as never);
    vi.mocked(getResponseBySingleUseId).mockReturnValue(() => Promise.resolve(null) as never);
  });

  test("may continue with this link's cookie, not without one, another link's or, over HTTPS, a plain-named one", async () => {
    expect(await open()).toBe(false);
    cookieNames.add("__Host-formbricks.in-progress.anotherlink00000000000001");
    expect(await open()).toBe(false);
    cookieNames.add(`formbricks.in-progress.${distributionId}`);
    expect(await open()).toBe(false);
    cookieNames.add(`__Host-formbricks.in-progress.${distributionId}`);
    expect(await open()).toBe(true);
  });

  test("a preview, offline support, a single-use link and the setting off never continue", async () => {
    cookieNames.add(`__Host-formbricks.in-progress.${distributionId}`);

    expect(await open({ searchParams: { preview: "true" } })).toBe(false);
    expect(await open({ searchParams: { offlineSupport: "true" } })).toBe(false);
    expect(await open({ singleUseId: "single-use-1" })).toBe(false);
    expect(await open({ enabled: false })).toBe(false);
  });

  test("tells the page whether the setting is on, so it asks for no key while it is off", async () => {
    await open();
    expect(renderSurvey).toHaveBeenLastCalledWith(expect.objectContaining({ isFinishLaterOn: true }));
    await open({ enabled: false });
    expect(renderSurvey).toHaveBeenLastCalledWith(expect.objectContaining({ isFinishLaterOn: false }));
  });
});
