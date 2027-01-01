import { describe, expect, test } from "vitest";
import type { TSurvey } from "@formbricks/types/surveys/types";
import { type TEditorHistory } from "@/lib/editor-history";
import { type TSurveyStep, adoptSegment, withAdoptedSegment } from "./history-segment";

const segment = (id: string, filters: unknown[] = []) =>
  ({ id, filters, isPrivate: true }) as unknown as TSurvey["segment"];
const snapshot = (name: string, seg: TSurvey["segment"], type: TSurvey["type"] = "link") =>
  ({ id: "survey", name, type, segment: seg }) as unknown as TSurvey;
const toStep = (survey: TSurvey): TSurveyStep => ({ survey, isGroup: false });
const historyOf = (past: TSurvey[], future: TSurvey[] = []): TEditorHistory<TSurveyStep> => ({
  past: past.map(toStep),
  future: future.map(toStep),
  lastRecordedAt: 1,
});

describe("withAdoptedSegment", () => {
  test("snapshots on the segment the server deleted take the server's answer", () => {
    const history = historyOf([snapshot("a", segment("private"))], [snapshot("c", segment("private"))]);
    const next = withAdoptedSegment(history, segment("private"), null);

    expect(next.past[0].survey.segment).toBeNull();
    expect(next.future[0].survey.segment).toBeNull();
    expect(next.past[0].survey.name).toBe("a");
    expect(next.lastRecordedAt).toBe(1);
  });

  test("snapshots on a temporary segment take the one the save created", () => {
    const created = segment("created");
    const next = withAdoptedSegment(historyOf([snapshot("a", segment("temp"))]), segment("temp"), created);
    expect(next.past[0].survey.segment).toEqual(created);
  });

  test("snapshots keep their own filters when they adopt the created segment", () => {
    const created = segment("created", ["saved filter"]);
    const next = withAdoptedSegment(historyOf([snapshot("a", segment("temp"))]), segment("temp"), created);
    expect(next.past[0].survey.segment).toEqual({ ...created, filters: [] });
  });

  test("app snapshots on a deleted private segment get a temporary one with their filters", () => {
    const history = historyOf([snapshot("a", segment("private", ["filter"]), "app")]);
    const next = withAdoptedSegment(history, segment("private"), null);

    expect(next.past[0].survey.segment).toMatchObject({
      id: "temp",
      isPrivate: true,
      filters: ["filter"],
      surveys: ["survey"],
    });
  });

  test("snapshots on another segment, or none, are the author's and stay", () => {
    const shared = snapshot("shared", segment("shared"));
    const none = snapshot("none", null);
    const next = withAdoptedSegment(historyOf([shared, none]), segment("temp"), segment("created"));
    expect(next.past).toEqual([shared, none].map(toStep));
  });

  test("the same segment coming back changes nothing", () => {
    const history = historyOf([snapshot("a", segment("private"))]);
    expect(withAdoptedSegment(history, segment("private"), segment("private"))).toBe(history);
    expect(withAdoptedSegment(history, null, null)).toBe(history);
  });
});

describe("adoptSegment", () => {
  test("an app survey whose private segment the server deleted gets a temporary one with its filters", () => {
    const survey = snapshot("a", segment("private", ["filter"]), "app");
    expect(adoptSegment(survey, null)).toMatchObject({
      id: "temp",
      isPrivate: true,
      filters: ["filter"],
      surveys: ["survey"],
    });
  });

  test("a link survey takes the server's null", () => {
    expect(adoptSegment(snapshot("a", segment("private", ["filter"])), null)).toBeNull();
  });
});
