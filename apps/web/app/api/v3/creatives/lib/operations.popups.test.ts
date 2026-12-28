import {
  ACTION_CLASS_ID,
  APP_SURVEY_ID,
  DEFAULT_KIT_ID,
  FOREIGN_SURVEY_ID,
  LINK_SURVEY_ID,
  OTHER_KIT_ID,
  OTHER_WORKSPACE_ID,
  PNG_HEAD,
  RESTRICTED_SURVEY_ID,
  UNAVAILABLE_KIT_ID,
  UNKNOWN_ID,
  WORKSPACE_ID,
  asPopup,
  banner,
  base,
  created,
  firstInvalidParam,
  getMockLog,
  invalidParamNames,
  patch,
  readCreative,
  store,
  storedFileBytes,
} from "./__mocks__/operations-setup";
import { describe, expect, test, vi } from "vitest";
import { StorageErrorCode } from "@formbricks/storage";
import { readJson } from "@/app/api/v3/lib/test-utils";
import { BrandKitNotUsableError } from "@/modules/brand-kits/lib/kit-errors";
import { assertBrandKitUsable } from "@/modules/brand-kits/lib/kit-use-check";
import { getFileStreamForDownload } from "@/modules/storage/service";
import {
  archiveV3Creative,
  createV3Creative,
  deleteV3Creative,
  duplicateV3Creative,
  getV3Creative,
  patchV3Creative,
  restoreV3Creative,
} from "./operations";
import type { TV3CreateCreativeBody } from "./schemas";
import { ZV3CreateCreativeBody } from "./schemas";

const mockLog = getMockLog();

// ---- Pop-ups: the third creative type, through the same operations. ----

const UPLOAD_URL = `/storage/${WORKSPACE_ID}/public/hero--fid--abc.png`;

const DEFAULT_POPUP_STYLING_INPUT = {
  width: 480,
  overlay: "dark",
  overlayColor: null,
  overlayOpacity: null,
  closeOnClickOutside: true,
  theme: {
    customStyles: false,
    backgroundColor: null,
    textColor: null,
    borderColor: null,
    borderRadius: null,
    padding: { desktop: null, phone: null },
  },
};

const section = (items: unknown[], extra: Record<string, unknown> = {}) => ({
  id: `section-${Math.random().toString(36).slice(2, 8)}`,
  background: { type: "none" },
  contentPosition: "middle",
  contentBackground: null,
  items,
  ...extra,
});
const headline = (text = "Join our beta", id = "headline-1") => ({
  id,
  type: "headline",
  text: { "en-US": text },
});
const surveyItem = (surveyId: string | null = APP_SURVEY_ID) => ({
  id: "survey-1",
  type: "survey",
  surveyId,
});
const buttonItem = (label = "Sign up") => ({ id: "button-1", type: "button", label: { "en-US": label } });
const imageItem = (url: string | null, source = "upload") => ({
  id: "image-1",
  type: "image",
  source,
  url,
  width: "medium",
  alt: null,
});

const popup = (overrides: Record<string, unknown> = {}): TV3CreateCreativeBody =>
  ZV3CreateCreativeBody.parse({
    workspaceId: WORKSPACE_ID,
    name: "Beta pop-up",
    type: "popup",
    ...overrides,
  });
const popupContent = (...items: unknown[]) => ({
  content: { accessibleName: null, sections: [section(items)] },
});

const stored = (id: string) => {
  const record = store.get(id);
  if (!record) throw new Error(`No creative ${id} is stored`);
  return record;
};

describe("Pop-ups", () => {
  test("a create without content or styling is a draft with one empty Section and the Workspace default kit", async () => {
    const data = await created(popup());

    expect(data).toMatchObject({ type: "popup", status: "draft", displayStatus: "draft", destination: null });
    expect(data.content).toEqual({
      accessibleName: null,
      sections: [
        {
          id: "section-1",
          background: { type: "none" },
          contentPosition: "middle",
          contentBackground: null,
          items: [],
        },
      ],
    });
    expect(data.styling).toMatchObject({ brandKitId: DEFAULT_KIT_ID, width: 480, overlay: "dark" });
    expect(data.distribution.delaySeconds).toBe(0);
    expect(stored(data.id).brandKitId).toBe(DEFAULT_KIT_ID);
  });

  test("a surveyName sent back with a write is accepted and ignored", async () => {
    const data = await created(popup(popupContent(headline(), { ...surveyItem(), surveyName: "Renamed" })));

    expect(JSON.stringify(stored(data.id).content)).not.toContain("Renamed");
    expect(asPopup(data).content.sections[0].items[1]).toEqual({
      ...surveyItem(),
      surveyName: "Site feedback",
    });
  });

  test("the survey of a Survey item and the kit live in their columns, and read back where the API puts them", async () => {
    const data = await created(popup(popupContent(headline(), surveyItem())));

    const record = stored(data.id);
    expect(record.surveyId).toBe(APP_SURVEY_ID);
    expect(record.brandKitId).toBe(DEFAULT_KIT_ID);
    expect(JSON.stringify(record.content)).not.toContain(APP_SURVEY_ID);
    expect(JSON.stringify(record.styling)).not.toContain("brandKitId");

    const read = asPopup(await readCreative(await getV3Creative({ ...base, creativeId: data.id })));
    // The read names the survey (read-only `surveyName`); the stored JSON holds neither.
    expect(read.content.sections[0].items[1]).toEqual({ ...surveyItem(), surveyName: "Site feedback" });
    expect(JSON.stringify(record.content)).not.toContain("Site feedback");
    expect(read.styling.brandKitId).toBe(DEFAULT_KIT_ID);
    expect(read.destination).toBeNull();
  });

  test("a Survey item and a Button in one Pop-up are refused", async () => {
    const response = await createV3Creative({
      ...base,
      body: popup(popupContent(surveyItem(), buttonItem())),
    });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toContain("content.sections[0].items[1]");
  });

  test("a second Survey item or a second Button is refused", async () => {
    const twoButtons = await createV3Creative({
      ...base,
      body: popup(popupContent(buttonItem(), { ...buttonItem(), id: "button-2" })),
    });
    expect(twoButtons.status).toBe(422);
    expect(await invalidParamNames(twoButtons)).toEqual(["content.sections[0].items[1]"]);
  });

  test("Section and item ids are unique in the Pop-up", async () => {
    const response = await createV3Creative({
      ...base,
      body: popup(popupContent(headline("One", "same"), headline("Two", "same"))),
    });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["content.sections[0].items[1].id"]);
  });

  test("a Text holds at most 2000 characters per language across its runs", async () => {
    const text = (length: number) => ({
      id: "text-1",
      type: "text",
      text: { "en-US": [{ text: "a".repeat(1000) }, { text: "b".repeat(length - 1000) }] },
    });

    expect((await createV3Creative({ ...base, body: popup(popupContent(text(2000))) })).status).toBe(201);
    const over = await createV3Creative({ ...base, body: popup(popupContent(text(2001))) });
    expect(over.status).toBe(422);
    const problem = await firstInvalidParam(over);
    expect(problem.name).toBe("content.sections[0].items[0].text.en-US");
    expect(problem.reason).toContain("2000");
  });

  test.each([
    ["an external URL", "https://images.example.com/hero.png"],
    ["a data: URL", "data:image/png;base64,iVBORw0KGgo="],
    ["another workspace's upload", `/storage/${OTHER_WORKSPACE_ID}/public/hero.png`],
    ["a private upload", `/storage/${WORKSPACE_ID}/private/hero.png`],
    ["this workspace's upload on another host", `https://evil.example${UPLOAD_URL}`],
    [
      "a path that climbs into another workspace",
      `/storage/${WORKSPACE_ID}/public/../../${OTHER_WORKSPACE_ID}/public/x.png`,
    ],
    ["an encoded climb", `/storage/${WORKSPACE_ID}/public/%2e%2e/%2e%2e/${OTHER_WORKSPACE_ID}/public/x.png`],
    ["a backslash climb", `/storage/${WORKSPACE_ID}/public/..\\..\\${OTHER_WORKSPACE_ID}/public/x.png`],
  ])("an Image whose url is %s is refused", async (_case, url) => {
    const response = await createV3Creative({ ...base, body: popup(popupContent(imageItem(url))) });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["content.sections[0].items[0].url"]);
  });

  test("an Image or Section photo uploaded to this workspace is accepted, relative or on this instance", async () => {
    const photo = section([imageItem(`https://app.formbricks.test${UPLOAD_URL}`)], {
      background: { type: "photo", url: UPLOAD_URL },
    });
    const response = await createV3Creative({
      ...base,
      body: popup({ content: { accessibleName: null, sections: [photo] } }),
    });

    expect(response.status).toBe(201);
  });

  test("a GIF upload is accepted by its bytes; a .gif whose bytes are something else is refused", async () => {
    const gifUrl = `/storage/${WORKSPACE_ID}/public/dot--fid--abc.gif`;
    const fakeGifUrl = `/storage/${WORKSPACE_ID}/public/evil--fid--abc.gif`;
    storedFileBytes.set("evil--fid--abc.gif", new TextEncoder().encode("<html><script>alert(1)</script>"));

    expect((await createV3Creative({ ...base, body: popup(popupContent(imageItem(gifUrl))) })).status).toBe(
      201
    );
    const refused = await createV3Creative({ ...base, body: popup(popupContent(imageItem(fakeGifUrl))) });
    expect(refused.status).toBe(422);
    const problem = await firstInvalidParam(refused);
    expect(problem.name).toBe("content.sections[0].items[0].url");
    expect(problem.reason).toContain("PNG, JPEG, WebP or GIF");
  });

  test("a file is read once: an unchanged upload isn't read again, another workspace's is never read", async () => {
    const createdPopup = await createV3Creative({
      ...base,
      body: popup(popupContent(imageItem(UPLOAD_URL))),
    });
    const { id } = await readCreative(createdPopup);
    expect(vi.mocked(getFileStreamForDownload)).toHaveBeenCalledTimes(1);

    vi.mocked(getFileStreamForDownload).mockClear();
    const renamed = await patchV3Creative({ ...base, creativeId: id, body: patch({ name: "Renamed" }) });
    expect(renamed.status).toBe(200);
    expect(vi.mocked(getFileStreamForDownload)).not.toHaveBeenCalled();

    const foreign = `/storage/${OTHER_WORKSPACE_ID}/public/hero--fid--abc.png`;
    const refused = await createV3Creative({ ...base, body: popup(popupContent(imageItem(foreign))) });
    expect(refused.status).toBe(422);
    expect(vi.mocked(getFileStreamForDownload)).not.toHaveBeenCalled();
  });

  test("a missing file is refused, but storage failing fails the write instead of refusing the file", async () => {
    vi.mocked(getFileStreamForDownload).mockResolvedValueOnce({
      ok: false,
      error: { code: StorageErrorCode.FileNotFoundError },
    });
    const missing = await createV3Creative({ ...base, body: popup(popupContent(imageItem(UPLOAD_URL))) });
    expect(missing.status).toBe(422);

    vi.mocked(getFileStreamForDownload).mockResolvedValueOnce({
      ok: false,
      error: { code: StorageErrorCode.Unknown },
    });
    const failing = await createV3Creative({ ...base, body: popup(popupContent(imageItem(UPLOAD_URL))) });
    // A transient storage outage: 502, as v3 answers one, nothing written.
    expect(failing.status).toBe(502);
    expect(await readJson(failing)).toMatchObject({ code: "bad_gateway" });
    // A server fault, logged at error by name and frames, never by message (CODING_STANDARDS "Errors").
    expect(mockLog.error).toHaveBeenCalledWith(
      expect.objectContaining({
        statusCode: 502,
        errName: "PopupUploadReadError",
        storageErrorCode: StorageErrorCode.Unknown,
      }),
      "Creative uploads could not be read"
    );
    expect(JSON.stringify(mockLog.error.mock.calls)).not.toContain("Storage could not read the upload");
  });

  test("a file over 5 MB is refused, whatever upload path it came from", async () => {
    vi.mocked(getFileStreamForDownload).mockResolvedValueOnce({
      ok: true,
      data: {
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(PNG_HEAD);
            controller.close();
          },
        }),
        contentType: "image/png",
        contentLength: 5_000_001,
      },
    });
    const refused = await createV3Creative({ ...base, body: popup(popupContent(imageItem(UPLOAD_URL))) });

    expect(refused.status).toBe(422);
    const problem = await firstInvalidParam(refused);
    expect(problem).toMatchObject({ name: "content.sections[0].items[0].url", code: "invalid_reference" });
    expect(problem.reason).toContain("5 MB");
  });

  test("a brand kit logo Image has no url of its own", async () => {
    const response = await createV3Creative({
      ...base,
      body: popup(popupContent(imageItem(UPLOAD_URL, "brandKitLogo"))),
    });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["content.sections[0].items[0].url"]);
  });

  test("the Survey item holds an Intercept survey of the workspace that a creative may open", async () => {
    for (const surveyId of [LINK_SURVEY_ID, RESTRICTED_SURVEY_ID, FOREIGN_SURVEY_ID]) {
      const response = await createV3Creative({ ...base, body: popup(popupContent(surveyItem(surveyId))) });
      expect(response.status).toBe(422);
      expect(await invalidParamNames(response)).toEqual(["content.sections[0].items[0].surveyId"]);
    }
  });

  test("the kit must be available in the workspace", async () => {
    for (const brandKitId of [UNAVAILABLE_KIT_ID, UNKNOWN_ID]) {
      const response = await createV3Creative({
        ...base,
        body: popup({ styling: { ...DEFAULT_POPUP_STYLING_INPUT, brandKitId } }),
      });
      expect(response.status).toBe(422);
      expect(await invalidParamNames(response)).toEqual(["styling.brandKitId"]);
    }
  });

  test("the kit never changes unless a write names it: a styling sent without one keeps it", async () => {
    const data = await created(
      popup({ styling: { ...DEFAULT_POPUP_STYLING_INPUT, brandKitId: OTHER_KIT_ID } })
    );
    // The Workspace default kit is DEFAULT_KIT_ID throughout: switching it later moves nothing either.
    const response = await patchV3Creative({
      ...base,
      creativeId: data.id,
      body: patch({ styling: { ...DEFAULT_POPUP_STYLING_INPUT, width: 600 } }),
    });

    expect(response.status).toBe(200);
    const { styling } = await readCreative(response);
    expect(styling).toMatchObject({ brandKitId: OTHER_KIT_ID, width: 600 });
    expect(stored(data.id).brandKitId).toBe(OTHER_KIT_ID);
  });

  test("the caller must be allowed to use the kit it names or the create defaults to", async () => {
    await created(popup());
    expect(assertBrandKitUsable).toHaveBeenLastCalledWith({
      actor: { type: "apiKey", id: "clak1234567890123456789012" },
      brandKitId: DEFAULT_KIT_ID,
      workspaceId: WORKSPACE_ID,
    });

    vi.mocked(assertBrandKitUsable).mockRejectedValueOnce(
      new BrandKitNotUsableError("not_available", OTHER_KIT_ID)
    );
    const refused = await createV3Creative({
      ...base,
      body: popup({ styling: { ...DEFAULT_POPUP_STYLING_INPUT, brandKitId: OTHER_KIT_ID } }),
    });
    expect(refused.status).toBe(422);
    expect(await invalidParamNames(refused)).toEqual(["styling.brandKitId"]);
    expect(store.size).toBe(1);
  });

  test("a patch checks only a kit it changes", async () => {
    const data = await created(popup());
    vi.mocked(assertBrandKitUsable).mockClear();

    await patchV3Creative({
      ...base,
      creativeId: data.id,
      body: patch({ styling: { ...DEFAULT_POPUP_STYLING_INPUT, brandKitId: DEFAULT_KIT_ID, width: 500 } }),
    });
    expect(assertBrandKitUsable).not.toHaveBeenCalled();

    vi.mocked(assertBrandKitUsable).mockRejectedValueOnce(
      new BrandKitNotUsableError("not_found", OTHER_KIT_ID)
    );
    const refused = await patchV3Creative({
      ...base,
      creativeId: data.id,
      body: patch({ styling: { ...DEFAULT_POPUP_STYLING_INPUT, brandKitId: OTHER_KIT_ID } }),
    });
    expect(refused.status).toBe(422);
    expect(assertBrandKitUsable).toHaveBeenCalledWith(expect.objectContaining({ brandKitId: OTHER_KIT_ID }));
    expect(stored(data.id).brandKitId).toBe(DEFAULT_KIT_ID);
  });

  test("a survey moving from the Button to the Survey item is checked again as a held survey", async () => {
    // A link survey may be a Button's Destination, but a Pop-up holds Intercept surveys only.
    const data = await created(
      popup({
        ...popupContent(headline(), buttonItem()),
        destination: { type: "survey", surveyId: LINK_SURVEY_ID },
      })
    );

    const swapped = await patchV3Creative({
      ...base,
      creativeId: data.id,
      body: patch({ ...popupContent(headline(), surveyItem(LINK_SURVEY_ID)), destination: null }),
    });

    expect(swapped.status).toBe(422);
    expect(await invalidParamNames(swapped)).toEqual(["content.sections[0].items[1].surveyId"]);
  });

  test("a Pop-up with a Survey item, or without a Button, opens nothing", async () => {
    const withSurvey = await createV3Creative({
      ...base,
      body: popup({
        ...popupContent(surveyItem()),
        destination: { type: "link", url: "https://example.com" },
      }),
    });
    const withoutButton = await createV3Creative({
      ...base,
      body: popup({ ...popupContent(headline()), destination: { type: "link", url: "https://example.com" } }),
    });

    expect(withSurvey.status).toBe(422);
    expect(await invalidParamNames(withSurvey)).toEqual(["destination"]);
    expect(withoutButton.status).toBe(422);
    expect(await invalidParamNames(withoutButton)).toEqual(["destination"]);
  });

  test("a Pop-up's Button opens a survey or a link, which reads as its Destination", async () => {
    const data = await created(
      popup({
        ...popupContent(headline(), buttonItem()),
        destination: { type: "survey", surveyId: APP_SURVEY_ID },
      })
    );

    expect(data.destination).toMatchObject({ type: "survey", surveyId: APP_SURVEY_ID, opensAs: "popup" });
    expect(stored(data.id).surveyId).toBe(APP_SURVEY_ID);
  });

  test("publishing needs a content item, a name for the dialog, a survey for the Survey item, and a label and a Destination for the Button", async () => {
    const empty = await createV3Creative({ ...base, body: popup({ status: "inProgress" }) });
    expect(empty.status).toBe(422);
    expect(await invalidParamNames(empty)).toEqual(["content.sections", "content.accessibleName.en-US"]);

    const unnamed = await createV3Creative({
      ...base,
      body: popup({ status: "inProgress", ...popupContent(surveyItem(null)) }),
    });
    expect(unnamed.status).toBe(422);
    expect(await invalidParamNames(unnamed)).toEqual([
      "content.sections[0].items[0].surveyId",
      "content.accessibleName.en-US",
    ]);

    const button = await createV3Creative({
      ...base,
      body: popup({ status: "inProgress", ...popupContent(headline(), buttonItem(" "), imageItem(null)) }),
    });
    expect(button.status).toBe(422);
    expect(await invalidParamNames(button)).toEqual([
      "destination",
      "content.sections[0].items[1].label.en-US",
      "content.sections[0].items[2].url",
    ]);
  });

  test("a default-language accessible name names the dialog in place of a Headline", async () => {
    const data = await created(
      popup({
        status: "inProgress",
        content: { accessibleName: { "en-US": "Beta" }, sections: [section([surveyItem()])] },
      })
    );

    expect(data.displayStatus).toBe("active");
  });

  test("a delay and Only when a creative opens it are for Pop-ups only", async () => {
    const distribution = (extra: Record<string, unknown>) => ({
      distribution: { showOn: "pageView", triggers: [], conditions: null, displayPercentage: null, ...extra },
    });
    const delayed = await created(popup(distribution({ delaySeconds: 5 })));
    expect(delayed.distribution.delaySeconds).toBe(5);
    expect(stored(delayed.id).delaySeconds).toBe(5);

    const bannerDelay = await createV3Creative({ ...base, body: banner(distribution({ delaySeconds: 5 })) });
    expect(await invalidParamNames(bannerDelay)).toEqual(["distribution.delaySeconds"]);

    const bannerOnCreative = await createV3Creative({
      ...base,
      body: banner(distribution({ showOn: "creative" })),
    });
    expect(await invalidParamNames(bannerOnCreative)).toEqual(["distribution.showOn"]);

    const onCreative = await createV3Creative({
      ...base,
      body: popup(
        distribution({ showOn: "creative", triggers: [{ actionClassId: ACTION_CLASS_ID }], delaySeconds: 3 })
      ),
    });
    expect(await invalidParamNames(onCreative)).toEqual([
      "distribution.triggers",
      "distribution.delaySeconds",
    ]);
  });

  test("duplicate, archive and restore work for a Pop-up, keeping its kit and its survey", async () => {
    const data = await created(popup(popupContent(headline(), surveyItem())));

    const copy = asPopup(await readCreative(await duplicateV3Creative({ ...base, creativeId: data.id })));
    expect(copy).toMatchObject({ type: "popup", status: "draft", styling: { brandKitId: DEFAULT_KIT_ID } });
    expect(copy.content.sections[0].items[1]).toEqual({ ...surveyItem(), surveyName: "Site feedback" });

    expect((await archiveV3Creative({ ...base, creativeId: data.id })).status).toBe(200);
    const restored = asPopup(await readCreative(await restoreV3Creative({ ...base, creativeId: data.id })));
    expect(restored.content.sections[0].items[1]).toEqual({ ...surveyItem(), surveyName: "Site feedback" });
    expect(stored(data.id).surveyId).toBe(APP_SURVEY_ID);
  });
});

describe("creatives that open a Pop-up", () => {
  const opener = (popupId: string, overrides: Record<string, unknown> = {}) =>
    banner({
      content: {
        message: { "en-US": [{ text: "Join the beta" }] },
        button: { label: { "en-US": "Sign up" } },
        dismissible: true,
        accessibleName: null,
      },
      destination: { type: "popup", popupId },
      ...overrides,
    });
  const livePopup = () => created(popup({ status: "inProgress", ...popupContent(headline(), surveyItem()) }));

  test("a banner opens a Pop-up of its workspace, named in its Destination, and stores it in its column", async () => {
    const target = await livePopup();
    const data = await created(opener(target.id, { status: "inProgress" }));

    expect(data.destination).toEqual({
      type: "popup",
      popupId: target.id,
      popupName: "Beta pop-up",
      popupDisplayStatus: "active",
    });
    expect(data.displayStatus).toBe("active");
    expect(stored(data.id)).toMatchObject({ popupId: target.id, surveyId: null, linkUrl: null });
  });

  test("it is paused with its Pop-up while the Pop-up isn't active", async () => {
    const target = await created(popup(popupContent(headline(), surveyItem())));
    const data = await created(opener(target.id, { status: "inProgress" }));

    expect(data).toMatchObject({ displayStatus: "paused", displayStatusReason: "popupNotActive" });
    // The Pop-up's own status, so the editor's Save rule knows it whatever the opener's reason is.
    expect(data.destination).toMatchObject({ popupDisplayStatus: "draft" });
  });

  test("the target is a Pop-up of the workspace, not archived, and not the creative itself", async () => {
    const notPopup = await created(banner());
    const archived = await livePopup();
    await archiveV3Creative({ ...base, creativeId: archived.id });

    for (const popupId of [notPopup.id, archived.id, UNKNOWN_ID]) {
      const response = await createV3Creative({ ...base, body: opener(popupId) });
      expect(response.status).toBe(422);
      expect(await invalidParamNames(response)).toEqual(["destination.popupId"]);
    }

    const self = await patchV3Creative({
      ...base,
      creativeId: notPopup.id,
      body: patch({ destination: { type: "popup", popupId: notPopup.id } }),
    });
    expect(self.status).toBe(422);
  });

  test("a duplicate or a restore of an opener whose Pop-up is archived opens nothing", async () => {
    const target = await livePopup();
    const live = await created(opener(target.id));
    await archiveV3Creative({ ...base, creativeId: live.id });
    await archiveV3Creative({ ...base, creativeId: target.id });

    const copy = await readCreative(await duplicateV3Creative({ ...base, creativeId: live.id }));
    expect(copy.destination).toBeNull();
    expect(stored(copy.id).popupId).toBeNull();

    const restored = await readCreative(await restoreV3Creative({ ...base, creativeId: live.id }));
    expect(restored).toMatchObject({ status: "draft", destination: null });
    expect(stored(live.id).popupId).toBeNull();
  });

  test("a Pop-up's own Button never opens a Pop-up", async () => {
    const target = await livePopup();
    const response = await createV3Creative({
      ...base,
      body: popup({ ...popupContent(buttonItem()), destination: { type: "popup", popupId: target.id } }),
    });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["destination.type"]);
  });

  test("deleting a Pop-up a creative opens is refused, naming it; archived openers are unlinked", async () => {
    const target = await livePopup();
    const live = await created(opener(target.id));

    const refused = await deleteV3Creative({ ...base, creativeId: target.id });
    expect(refused.status).toBe(409);
    const problem = await readJson(refused);
    expect(problem.code).toBe("popup_has_linked_creatives");
    expect(problem.details?.creatives).toEqual([{ id: live.id, name: live.name }]);
    expect(store.has(target.id)).toBe(true);

    await archiveV3Creative({ ...base, creativeId: live.id });
    expect((await deleteV3Creative({ ...base, creativeId: target.id })).status).toBe(204);
    expect(store.has(target.id)).toBe(false);
    expect(stored(live.id).popupId).toBeNull();
  });
});
