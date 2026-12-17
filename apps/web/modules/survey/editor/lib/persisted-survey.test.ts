import { describe, expect, test } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { getPersistedSurvey } from "./persisted-survey";

const survey = (name: string): TSurvey => ({ id: "survey-1", name }) as unknown as TSurvey;

describe("getPersistedSurvey", () => {
  test("is the server's survey when nothing was saved in this editor", () => {
    const serverSurvey = survey("from the server");

    expect(getPersistedSurvey(serverSurvey, null)).toBe(serverSurvey);
  });

  test("is what the manual save stored while the refresh it started has not landed", () => {
    const serverSurvey = survey("before the save");
    const savedSurvey = survey("after the save");

    expect(getPersistedSurvey(serverSurvey, { serverSurvey, savedSurvey })).toBe(savedSurvey);
  });

  test("is the server's survey again once the refresh brings a new one", () => {
    const serverSurvey = survey("before the save");
    const savedSurvey = survey("after the save");
    const refreshedSurvey = survey("after the refresh");

    expect(getPersistedSurvey(refreshedSurvey, { serverSurvey, savedSurvey })).toBe(refreshedSurvey);
  });
});
