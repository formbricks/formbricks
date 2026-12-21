import { describe, expect, test } from "vitest";
import { getEditorLayout } from "./editor-layout";

describe("getEditorLayout", () => {
  test("a Link chooses who may answer, sets its share card and pretty URL, and previews the share card", () => {
    expect(getEditorLayout("link")).toEqual({
      whoMayAnswer: true,
      shareCard: true,
      prettyUrl: true,
      preview: "link_preview",
    });
  });

  test("a Website embed holds no invites and no share card, and previews the embedded survey", () => {
    expect(getEditorLayout("website_embed")).toEqual({
      whoMayAnswer: false,
      shareCard: false,
      prettyUrl: false,
      preview: "website_embed",
    });
  });

  test("an Email embed holds no invites and no share card, and previews the email", () => {
    expect(getEditorLayout("email_embed")).toEqual({
      whoMayAnswer: false,
      shareCard: false,
      prettyUrl: false,
      preview: "email_embed",
    });
  });
});
