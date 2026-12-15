import { notFound } from "next/navigation";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { findMatchingLocale, getAcceptedLanguages } from "@/lib/utils/locale";
import { renderSurvey } from "@/modules/survey/link/components/survey-renderer";
import { getResponseBySingleUseId } from "@/modules/survey/link/lib/data";
import { getLinkSurveyResponseCount } from "@/modules/survey/link/lib/response-count";
import { getServableLinkSurvey } from "@/modules/survey/link/lib/servable-survey";
import { getLinkSurveySingleUseAccess } from "@/modules/survey/link/lib/single-use-link";
import { getWorkspaceContextForLinkSurvey } from "@/modules/survey/link/lib/workspace";
import { LinkSurveyPage } from "./page";

vi.mock("next/navigation", () => ({ notFound: vi.fn() }));
vi.mock("@/lib/utils/locale", () => ({ findMatchingLocale: vi.fn(), getAcceptedLanguages: vi.fn() }));
vi.mock("@/modules/survey/link/lib/response-count", () => ({ getLinkSurveyResponseCount: vi.fn() }));
vi.mock("@/modules/survey/link/components/survey-inactive", () => ({ SurveyInactive: vi.fn() }));
vi.mock("@/modules/survey/link/components/survey-renderer", () => ({ renderSurvey: vi.fn() }));
vi.mock("@/modules/survey/link/lib/data", () => ({ getResponseBySingleUseId: vi.fn() }));
vi.mock("@/modules/survey/link/lib/servable-survey", () => ({ getServableLinkSurvey: vi.fn() }));
vi.mock("@/modules/survey/link/lib/single-use-link", () => ({ getLinkSurveySingleUseAccess: vi.fn() }));
vi.mock("@/modules/survey/link/lib/workspace", () => ({ getWorkspaceContextForLinkSurvey: vi.fn() }));
vi.mock("@/modules/survey/link/metadata", () => ({ getMetadataForLinkSurvey: vi.fn() }));

const surveyId = "clsurvey00000000000000000";

describe("LinkSurveyPage single-use response handoff", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getServableLinkSurvey).mockResolvedValue({
      id: surveyId,
      status: "inProgress",
      workspaceId: "workspace-1",
      welcomeCard: { showResponseCount: false },
    } as never);
    vi.mocked(getLinkSurveySingleUseAccess).mockReturnValue({
      allowed: true,
      singleUseId: "single-use-1",
    });
    vi.mocked(getResponseBySingleUseId).mockReturnValue(
      async () =>
        ({
          id: "response-1",
          finished: false,
          data: { answer: "private answer" },
          createdAt: new Date("2026-01-01T00:00:00.000Z"),
        }) as never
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
    vi.mocked(getServableLinkSurvey).mockResolvedValue({
      id: surveyId,
      status: "inProgress",
      workspaceId: "workspace-1",
      welcomeCard: { showResponseCount: true },
    } as never);
    vi.mocked(getLinkSurveySingleUseAccess).mockReturnValue({ allowed: true, singleUseId: undefined });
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

// ENG-8217: only a survey the page may not serve is "not found"; a failed lookup is a server error.
describe("LinkSurveyPage survey lookup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  test("404s a survey that is missing or not servable", async () => {
    vi.mocked(getServableLinkSurvey).mockResolvedValue(null);

    await LinkSurveyPage({ params: Promise.resolve({ surveyId }), searchParams: Promise.resolve({}) });

    expect(notFound).toHaveBeenCalled();
    expect(renderSurvey).not.toHaveBeenCalled();
  });

  test("lets a database failure reach the error boundary instead of 404ing", async () => {
    const error = new Error("timeout exceeded when trying to connect");
    vi.mocked(getServableLinkSurvey).mockRejectedValue(error);

    await expect(
      LinkSurveyPage({ params: Promise.resolve({ surveyId }), searchParams: Promise.resolve({}) })
    ).rejects.toBe(error);
    expect(notFound).not.toHaveBeenCalled();
  });
});
