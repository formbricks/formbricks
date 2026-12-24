import { describe, expect, test } from "vitest";
import { getDistributionRowMenu } from "./row-menu";

const row = (
  status: "draft" | "active" | "paused" | "archived",
  {
    type = "link",
    isSurveyLink = false,
    access = "anyone",
    responses = 0,
  }: {
    type?: "link" | "qr_code" | "social_post" | "website_embed" | "email_embed";
    isSurveyLink?: boolean;
    access?: "anyone" | "invite_only";
    responses?: number;
  } = {}
) => ({ type, status, isSurveyLink, access, stats: { responses } });

describe("getDistributionRowMenu", () => {
  test("an active Link offers edit, copy, pause, rename, archive and delete", () => {
    expect(getDistributionRowMenu(row("active"), { canEdit: true })).toEqual({
      actions: ["edit", "copyLink", "pause", "rename", "archive", "delete"],
      isDeleteBlocked: false,
    });
  });

  test("a paused one offers resume instead of pause", () => {
    expect(getDistributionRowMenu(row("paused"), { canEdit: true }).actions).toEqual([
      "edit",
      "copyLink",
      "resume",
      "rename",
      "archive",
      "delete",
    ]);
  });

  test("a draft can't be paused or archived, only deleted", () => {
    expect(getDistributionRowMenu(row("draft"), { canEdit: true }).actions).toEqual([
      "edit",
      "copyLink",
      "rename",
      "delete",
    ]);
  });

  test("an archived one offers only unarchive and delete", () => {
    expect(getDistributionRowMenu(row("archived"), { canEdit: true }).actions).toEqual([
      "unarchive",
      "delete",
    ]);
  });

  test("the Survey link is never archived or deleted", () => {
    expect(getDistributionRowMenu(row("active", { isSurveyLink: true }), { canEdit: true }).actions).toEqual([
      "edit",
      "copyLink",
      "pause",
      "rename",
    ]);
  });

  test("delete stays in the menu but is blocked once there are responses", () => {
    expect(getDistributionRowMenu(row("paused", { responses: 3 }), { canEdit: true })).toMatchObject({
      isDeleteBlocked: true,
    });
    expect(getDistributionRowMenu(row("archived", { responses: 1 }), { canEdit: true })).toEqual({
      actions: ["unarchive", "delete"],
      isDeleteBlocked: true,
    });
  });

  test("an invite-only Link has no link to copy, so a member who can't edit gets no menu", () => {
    const inviteOnly = row("active", { access: "invite_only" });
    expect(getDistributionRowMenu(inviteOnly, { canEdit: true }).actions).toEqual([
      "edit",
      "pause",
      "rename",
      "archive",
      "delete",
    ]);
    expect(getDistributionRowMenu(inviteOnly, { canEdit: false }).actions).toEqual([]);
  });

  test.each(["qr_code", "social_post", "website_embed", "email_embed"] as const)(
    "a %s has no link to copy, so a member who can't edit gets no menu",
    (type) => {
      expect(getDistributionRowMenu(row("active", { type }), { canEdit: true }).actions).toEqual([
        "edit",
        "pause",
        "rename",
        "archive",
        "delete",
      ]);
      expect(getDistributionRowMenu(row("active", { type }), { canEdit: false }).actions).toEqual([]);
    }
  );

  test("a member who can't edit only copies the link", () => {
    expect(getDistributionRowMenu(row("active"), { canEdit: false })).toEqual({
      actions: ["copyLink"],
      isDeleteBlocked: false,
    });
    expect(getDistributionRowMenu(row("archived"), { canEdit: false }).actions).toEqual([]);
  });
});
