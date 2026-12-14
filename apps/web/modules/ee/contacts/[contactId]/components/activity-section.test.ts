import { beforeEach, describe, expect, test, vi } from "vitest";
import { getDisplaysByContactId } from "@/lib/display/service";
import { getResponsesByContactId } from "@/lib/response/service";
import { getSurveys, getSurveysByIds } from "@/lib/survey/service";
import { getUser } from "@/lib/user/service";
import { getWorkspace } from "@/lib/workspace/service";
import { getSession } from "@/modules/auth/lib/session";
import { ActivitySection } from "./activity-section";

vi.mock("@/lib/constants", () => ({ DEFAULT_LOCALE: "en-US" }));
vi.mock("@/lib/display/service", () => ({ getDisplaysByContactId: vi.fn() }));
vi.mock("@/lib/response/service", () => ({ getResponsesByContactId: vi.fn() }));
vi.mock("@/lib/survey/service", () => ({ getSurveys: vi.fn(), getSurveysByIds: vi.fn() }));
vi.mock("@/lib/user/service", () => ({ getUser: vi.fn() }));
vi.mock("@/lib/workspace/service", () => ({ getWorkspace: vi.fn() }));
vi.mock("@/modules/auth/lib/session", () => ({ getSession: vi.fn() }));
vi.mock("@/lingodotdev/server", () => ({ getTranslate: vi.fn(async () => (key: string) => key) }));
vi.mock("./activity-timeline", () => ({ ActivityTimeline: () => null }));

const workspaceId = "clworkspace0000000000001";
const contactId = "clcontact00000000000001";
const visibleSurveyWhere = { visibility: "workspace" as const };
const surveyA = "clsurveya00000000000001";
const surveyB = "clsurveyb00000000000001";
const surveyC = "clsurveyc00000000000001";

const renderSection = () =>
  ActivitySection({ workspaceId, contactId, environmentTags: [], isReadOnly: false, visibleSurveyWhere });

describe("ActivitySection (ENG-7961)", () => {
  beforeEach(() => {
    vi.mocked(getWorkspace).mockResolvedValue({ id: workspaceId } as never);
    vi.mocked(getSession).mockResolvedValue({ user: { id: "cluser000000000000000001" } } as never);
    vi.mocked(getUser).mockResolvedValue({ id: "cluser000000000000000001", locale: "en-US" } as never);
    vi.mocked(getSurveysByIds).mockResolvedValue([
      { id: surveyA },
      { id: surveyB },
      { id: surveyC },
    ] as never);
    vi.mocked(getSurveys).mockResolvedValue([] as never);
  });

  test("loads only the surveys the contact's responses and displays reference, each once", async () => {
    vi.mocked(getResponsesByContactId).mockResolvedValue([
      { surveyId: surveyA },
      { surveyId: surveyB },
      { surveyId: surveyA },
    ] as never);
    vi.mocked(getDisplaysByContactId).mockResolvedValue([
      { surveyId: surveyB },
      { surveyId: surveyC },
    ] as never);

    const element = await renderSection();

    expect(getSurveysByIds).toHaveBeenCalledTimes(1);
    expect(getSurveysByIds).toHaveBeenCalledWith(
      workspaceId,
      [surveyA, surveyB, surveyC],
      visibleSurveyWhere
    );
    // The workspace-wide list is never loaded on the contact page.
    expect(getSurveys).not.toHaveBeenCalled();
    expect(element.props.surveys).toEqual([{ id: surveyA }, { id: surveyB }, { id: surveyC }]);
  });

  test("loads no surveys when the contact has no activity", async () => {
    vi.mocked(getResponsesByContactId).mockResolvedValue([] as never);
    vi.mocked(getDisplaysByContactId).mockResolvedValue([] as never);

    const element = await renderSection();

    expect(getSurveysByIds).not.toHaveBeenCalled();
    expect(getSurveys).not.toHaveBeenCalled();
    expect(element.props.surveys).toEqual([]);
  });
});
