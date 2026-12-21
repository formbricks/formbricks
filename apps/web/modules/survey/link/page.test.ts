import { beforeEach, describe, expect, test, vi } from "vitest";
import { findMatchingLocale, getAcceptedLanguages } from "@/lib/utils/locale";
import { renderSurvey } from "@/modules/survey/link/components/survey-renderer";
import { getResponseBySingleUseId } from "@/modules/survey/link/lib/data";
import { getLinkPageEntry } from "@/modules/survey/link/lib/link-entry";
import { getLinkSurveyResponseCount } from "@/modules/survey/link/lib/response-count";
import { getWorkspaceContextForLinkSurvey } from "@/modules/survey/link/lib/workspace";
import { LinkSurveyPage } from "./page";

vi.mock("next/navigation", () => ({ notFound: vi.fn() }));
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
