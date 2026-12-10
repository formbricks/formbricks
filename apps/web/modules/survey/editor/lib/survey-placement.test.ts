import { describe, expect, test } from "vitest";
import { getSurveyPlacement, withSurveyPlacement } from "./survey-placement";

const workspace = {
  placement: "center" as const,
  clickOutsideClose: true,
  overlay: "dark" as const,
  overlayColor: "#112233",
  overlayOpacity: 40,
};

describe("getSurveyPlacement", () => {
  test("a survey without its own placement starts from the workspace's", () => {
    expect(getSurveyPlacement(null, workspace)).toEqual(workspace);
    expect(getSurveyPlacement({ brandColor: "#000000" }, workspace)).toEqual(workspace);
  });

  test("outside a workspace it starts from a new workspace's placement: bottom right", () => {
    expect(getSurveyPlacement(undefined, null)).toEqual({
      placement: "bottomRight",
      clickOutsideClose: true,
      overlay: "none",
      overlayColor: null,
      overlayOpacity: null,
    });
  });

  test("the survey's own values win, field by field", () => {
    expect(getSurveyPlacement({ placement: "topLeft", clickOutsideClose: false }, workspace)).toEqual({
      ...workspace,
      placement: "topLeft",
      clickOutsideClose: false,
    });
  });

  test("the survey's overlay takes its own colour and opacity, never the workspace's custom ones", () => {
    expect(getSurveyPlacement({ overlay: "light" }, workspace)).toEqual({
      ...workspace,
      overlay: "light",
      overlayColor: null,
      overlayOpacity: null,
    });
  });
});

describe("withSurveyPlacement", () => {
  test("writes every placement field and keeps the survey's other overwrites", () => {
    expect(
      withSurveyPlacement(
        { brandColor: "#000000", placement: "center" },
        { ...workspace, placement: "bottomLeft" }
      )
    ).toEqual({ brandColor: "#000000", ...workspace, placement: "bottomLeft" });
  });
});
