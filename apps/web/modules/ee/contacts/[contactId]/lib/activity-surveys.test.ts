import { beforeEach, describe, expect, test, vi } from "vitest";
import { getSurveysByIds } from "@/lib/survey/service";
import { getContactActivitySurveys } from "./activity-surveys";

vi.mock("@/lib/survey/service", () => ({ getSurveysByIds: vi.fn() }));

const workspaceId = "clworkspace0000000000001";
const visibleSurveyWhere = { visibility: "workspace" as const };
const surveyA = "clsurveya00000000000001";
const surveyB = "clsurveyb00000000000001";
const surveyC = "clsurveyc00000000000001";

describe("getContactActivitySurveys (ENG-7961)", () => {
  beforeEach(() => {
    vi.mocked(getSurveysByIds, { partial: true, deep: true }).mockResolvedValue([{ id: surveyA }]);
  });

  test("loads the surveys the responses and displays reference, each id once", async () => {
    const surveys = await getContactActivitySurveys(
      workspaceId,
      [{ surveyId: surveyA }, { surveyId: surveyB }, { surveyId: surveyA }],
      [{ surveyId: surveyB }, { surveyId: surveyC }],
      visibleSurveyWhere
    );

    expect(getSurveysByIds).toHaveBeenCalledTimes(1);
    expect(getSurveysByIds).toHaveBeenCalledWith(
      workspaceId,
      [surveyA, surveyB, surveyC],
      visibleSurveyWhere
    );
    expect(surveys).toEqual([{ id: surveyA }]);
  });

  test("passes an empty id list when the contact has no activity", async () => {
    await getContactActivitySurveys(workspaceId, [], [], visibleSurveyWhere);

    expect(getSurveysByIds).toHaveBeenCalledWith(workspaceId, [], visibleSurveyWhere);
  });
});
