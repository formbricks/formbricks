import { describe, expect, test } from "vitest";
import type { TDistribution } from "./api-client";
import {
  baselineAfterPublish,
  buildLinkPatch,
  getLinkFormIssues,
  isStricterThanOpenSurveyLink,
  toLinkEditorForm,
} from "./link-editor-form";

const distribution = (overrides: Partial<TDistribution> = {}): TDistribution => ({
  id: "clink0000000000000000001",
  surveyId: "csurvey00000000000000001",
  name: "Newsletter",
  type: "link",
  status: "draft",
  isSurveyLink: false,
  link: "https://app.example.com/s/clink0000000000000000001",
  access: "anyone",
  hasPin: false,
  isVerifyEmailEnabled: false,
  recaptcha: null,
  finishLater: { enabled: true, duration: "1w" },
  shareCard: {},
  slug: null,
  stats: { opens: 0, responses: 0, completedResponses: 0, completionRate: 0, invites: 0 },
  createdAt: "2026-12-21T10:00:00.000Z",
  updatedAt: "2026-12-21T10:00:00.000Z",
  ...overrides,
});

const base = (d: TDistribution, savedPin: string | null = null) => ({ distribution: d, savedPin });

describe("buildLinkPatch", () => {
  test("an untouched form changes nothing", () => {
    const d = distribution({
      access: "invite_only",
      hasPin: true,
      isVerifyEmailEnabled: true,
      recaptcha: { enabled: true, threshold: 0.5 },
      shareCard: { title: { en: "Hi", de: "Hallo" }, ogImage: "https://cdn.example.com/a.png" },
      slug: "panel",
    });

    expect(buildLinkPatch(toLinkEditorForm(base(d)), base(d), "en")).toEqual({});
  });

  test("sends only what changed", () => {
    const d = distribution();
    const form = {
      ...toLinkEditorForm(base(d)),
      name: "  Partners  ",
      access: "invite_only" as const,
      slug: "partners",
    };

    expect(buildLinkPatch(form, base(d), "en")).toEqual({
      name: "Partners",
      access: "invite_only",
      slug: "partners",
    });
  });

  test("an emptied pretty URL removes it", () => {
    const d = distribution({ slug: "panel" });

    expect(buildLinkPatch({ ...toLinkEditorForm(base(d)), slug: "" }, base(d), "en")).toEqual({ slug: null });
  });

  test("a typed PIN sets it, switching it off removes it", () => {
    const withoutPin = base(distribution());
    const form = { ...toLinkEditorForm(withoutPin), pinEnabled: true };
    // Switched on with nothing typed yet: nothing to save.
    expect(buildLinkPatch(form, withoutPin, "en")).toEqual({});
    expect(buildLinkPatch({ ...form, pin: "1234" }, withoutPin, "en")).toEqual({ pin: "1234" });

    const withPin = base(distribution({ hasPin: true }), "1234");
    expect(buildLinkPatch({ ...toLinkEditorForm(withPin), pinEnabled: false }, withPin, "en")).toEqual({
      pin: null,
    });
  });

  test("the stored PIN fills the form and is sent only once changed", () => {
    const withPin = base(distribution({ hasPin: true }), "1234");
    const form = toLinkEditorForm(withPin);

    expect(form).toMatchObject({ pinEnabled: true, pin: "1234" });
    expect(buildLinkPatch(form, withPin, "en")).toEqual({});
    expect(buildLinkPatch({ ...form, pin: "9876" }, withPin, "en")).toEqual({ pin: "9876" });
  });

  test("a PIN left unfinished on a Link that now takes only invites is not sent", () => {
    const withPin = base(distribution({ hasPin: true }), "1234");
    const form = { ...toLinkEditorForm(withPin), access: "invite_only" as const };

    expect(buildLinkPatch({ ...form, pin: "" }, withPin, "en")).toEqual({ access: "invite_only" });
    expect(buildLinkPatch({ ...form, pin: "12" }, withPin, "en")).toEqual({ access: "invite_only" });
  });

  test("a member who isn't given the PIN has nothing to save", () => {
    const hidden = base(distribution({ hasPin: true }));

    expect(buildLinkPatch(toLinkEditorForm(hidden), hidden, "en")).toEqual({});
  });

  test("reCAPTCHA off with no stored setting is no change; a new threshold is", () => {
    const d = distribution({ recaptcha: null });
    const form = toLinkEditorForm(base(d));
    expect(form.recaptcha).toEqual({ enabled: false, threshold: 0.1 });
    expect(buildLinkPatch(form, base(d), "en")).toEqual({});

    expect(buildLinkPatch({ ...form, recaptcha: { enabled: true, threshold: 0.3 } }, base(d), "en")).toEqual({
      recaptcha: { enabled: true, threshold: 0.3 },
    });
  });

  test("Finish later is sent once it is switched or its time changes", () => {
    const d = distribution({ finishLater: { enabled: true, duration: "24h" } });
    const form = toLinkEditorForm(base(d));
    expect(form.finishLater).toEqual({ enabled: true, duration: "24h" });
    expect(buildLinkPatch(form, base(d), "en")).toEqual({});

    expect(
      buildLinkPatch({ ...form, finishLater: { enabled: false, duration: "24h" } }, base(d), "en")
    ).toEqual({ finishLater: { enabled: false, duration: "24h" } });
    expect(
      buildLinkPatch({ ...form, finishLater: { enabled: true, duration: "browserClose" } }, base(d), "en")
    ).toEqual({ finishLater: { enabled: true, duration: "browserClose" } });
  });

  test("a distribution from before Finish later shows it off, for one week once switched on", () => {
    const d = distribution({ finishLater: null });
    const form = toLinkEditorForm(base(d));

    expect(form.finishLater).toEqual({ enabled: false, duration: "1w" });
    expect(buildLinkPatch(form, base(d), "en")).toEqual({});
  });

  test("the share card goes whole, without empty texts, and keeps the default language's key", () => {
    const d = distribution({ shareCard: { title: { en: "Hi" }, ogImage: "https://cdn.example.com/a.png" } });
    const form = toLinkEditorForm(base(d));
    form.shareCard = {
      title: { en: "", de: "Hallo" },
      description: { en: "  ", de: "" },
      ogImage: "",
    };

    // The API needs the default language's key in a map it gets; an empty one falls back to the survey's text.
    expect(buildLinkPatch(form, base(d), "en")).toEqual({ shareCard: { title: { en: "", de: "Hallo" } } });
  });

  test("a share card emptied everywhere clears it", () => {
    const d = distribution({ shareCard: { title: { en: "Hi" } } });
    const form = toLinkEditorForm(base(d));
    form.shareCard.title = { en: "" };

    expect(buildLinkPatch(form, base(d), "en")).toEqual({ shareCard: {} });
  });
});

describe("baselineAfterPublish", () => {
  const published = { status: "active", updatedAt: "2026-12-21T11:00:00.000Z" } as const;

  test("Publish alone moves the baseline to what it answered", () => {
    const d = distribution({ shareCard: { title: { en: "Hi" }, ogImage: "https://cdn.example.com/a.png" } });
    // The same card with its keys the other way round is still the same card.
    const answer = distribution({
      ...published,
      shareCard: { ogImage: "https://cdn.example.com/a.png", title: { en: "Hi" } },
    });

    expect(baselineAfterPublish(d, answer)).toBe(answer);
  });

  test("a change made elsewhere keeps the old updatedAt, so the next save is refused", () => {
    const d = distribution();

    for (const change of [
      { name: "Renamed elsewhere" },
      { finishLater: { enabled: false, duration: "1w" } },
    ] satisfies Partial<TDistribution>[]) {
      expect(baselineAfterPublish(d, distribution({ ...published, ...change }))).toEqual({
        ...d,
        status: "active",
      });
    }
  });
});

describe("getLinkFormIssues", () => {
  test("a name is required", () => {
    const d = distribution();
    expect(getLinkFormIssues({ ...toLinkEditorForm(base(d)), name: "   " })).toEqual(["name_missing"]);
  });

  test("a PIN switched on needs four digits", () => {
    const d = distribution();
    const on = { ...toLinkEditorForm(base(d)), pinEnabled: true };

    expect(getLinkFormIssues({ ...on, pin: "" })).toEqual(["pin_invalid"]);
    expect(getLinkFormIssues({ ...on, pin: "12a4" })).toEqual(["pin_invalid"]);
    expect(getLinkFormIssues({ ...on, pin: "123" })).toEqual(["pin_invalid"]);
    expect(getLinkFormIssues({ ...on, pin: "0123" })).toEqual([]);
  });

  test("a PIN that doesn't apply (invite only) isn't checked", () => {
    const d = distribution();
    const form = { ...toLinkEditorForm(base(d)), access: "invite_only" as const, pinEnabled: true, pin: "" };

    expect(getLinkFormIssues(form)).toEqual([]);
  });
});

describe("isStricterThanOpenSurveyLink", () => {
  const open = {
    status: "active" as const,
    access: "anyone" as const,
    hasPin: false,
    isVerifyEmailEnabled: false,
    recaptchaEnabled: false,
  };
  const plain = {
    access: "anyone" as const,
    hasPin: false,
    isVerifyEmailEnabled: false,
    recaptchaEnabled: false,
  };

  test("a Link with a check the open Survey link lacks is stricter", () => {
    expect(isStricterThanOpenSurveyLink({ ...plain, access: "invite_only" }, open)).toBe(true);
    expect(isStricterThanOpenSurveyLink({ ...plain, hasPin: true }, open)).toBe(true);
    expect(isStricterThanOpenSurveyLink({ ...plain, isVerifyEmailEnabled: true }, open)).toBe(true);
    expect(isStricterThanOpenSurveyLink({ ...plain, recaptchaEnabled: true }, open)).toBe(true);
  });

  test("a Link with no more checks than the Survey link isn't", () => {
    expect(isStricterThanOpenSurveyLink(plain, open)).toBe(false);
    expect(isStricterThanOpenSurveyLink({ ...plain, hasPin: true }, { ...open, hasPin: true })).toBe(false);
  });

  test("a Survey link that is paused or takes only invites is not open", () => {
    const strict = { ...plain, hasPin: true };
    expect(isStricterThanOpenSurveyLink(strict, { ...open, status: "paused" })).toBe(false);
    expect(isStricterThanOpenSurveyLink(strict, { ...open, access: "invite_only" })).toBe(false);
  });
});
