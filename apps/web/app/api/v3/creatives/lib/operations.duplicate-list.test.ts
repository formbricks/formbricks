import {
  API_KEY,
  APP_SURVEY_ID,
  PIN_SURVEY_ID,
  SESSION,
  SINGLE_USE_SURVEY_ID,
  SURVEYS,
  UNKNOWN_ID,
  WORKSPACE_ID,
  banner,
  base,
  created,
  feedbackButton,
  invalidParamNames,
  patch,
  readCreative,
  store,
  surveyFacts,
  withRelations,
} from "./__mocks__/operations-setup";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { readJson } from "@/app/api/v3/lib/test-utils";
import { getCustomCssPlanAllowed } from "@/modules/custom-css/lib/access";
import {
  findCreativeRecord,
  findCreativeRecordsPage,
  insertCreativeRecord,
  replaceCreativeRecord,
} from "@/modules/ee/creatives/lib/repository";
import {
  archiveV3Creative,
  createV3Creative,
  deleteV3Creative,
  duplicateV3Creative,
  getV3Creative,
  listV3Creatives,
  patchV3Creative,
  restoreV3Creative,
} from "./operations";

/**
 * Two requests on one creative, interleaved: the next request reads the creative, then `meanwhile`
 * runs to completion, and only then does that request go on to write. A write must build on what
 * `meanwhile` committed, not on its own earlier read (ENG-6602 review).
 */
const interleave = (meanwhile: () => Promise<unknown>) =>
  vi.mocked(findCreativeRecord).mockImplementationOnce(async (id: string, workspaceId: string) => {
    const stored = store.get(id);
    const read = stored?.workspaceId === workspaceId ? withRelations(stored) : null;
    await meanwhile();
    return read;
  });

describe("concurrent writes", () => {
  test("a stale rename keeps a pause made meanwhile", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));
    interleave(() => patchV3Creative({ ...base, creativeId: id, body: patch({ status: "paused" }) }));

    const response = await patchV3Creative({ ...base, creativeId: id, body: patch({ name: "Renamed" }) });

    expect(response.status).toBe(200);
    expect((await readJson(response)).data).toMatchObject({ name: "Renamed", status: "paused" });
    expect(store.get(id)).toMatchObject({ name: "Renamed", status: "paused" });
  });

  test("a stale rename can't bring back a creative archived meanwhile", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));
    interleave(() => archiveV3Creative({ ...base, creativeId: id }));

    const response = await patchV3Creative({ ...base, creativeId: id, body: patch({ name: "Renamed" }) });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["archivedAt"]);
    expect(store.get(id)).toMatchObject({ name: "Site feedback tab", archivedAt: expect.any(Date) });
  });

  describe("and its survey restricted meanwhile", () => {
    const LATER_RESTRICTED_SURVEY_ID = "clsx1234567890123456789012";

    /** Restricting the survey, as the survey side does it: it unlinks the archived creatives first. */
    const restrictSurvey = () => {
      SURVEYS.set(
        LATER_RESTRICTED_SURVEY_ID,
        surveyFacts(LATER_RESTRICTED_SURVEY_ID, { visibility: "restricted" })
      );
      for (const [id, record] of store) {
        if (record.surveyId === LATER_RESTRICTED_SURVEY_ID && record.archivedAt) {
          store.set(id, { ...record, surveyId: null });
        }
      }
    };

    const linkedCreative = () =>
      created(
        feedbackButton({
          status: "inProgress",
          destination: { type: "survey", surveyId: LATER_RESTRICTED_SURVEY_ID },
        })
      );

    beforeEach(() => {
      SURVEYS.set(LATER_RESTRICTED_SURVEY_ID, surveyFacts(LATER_RESTRICTED_SURVEY_ID));
      return () => {
        SURVEYS.delete(LATER_RESTRICTED_SURVEY_ID);
      };
    });

    test("a stale rename after Archive and Restrict doesn't relink, unarchive or resume it", async () => {
      const { id } = await linkedCreative();
      interleave(async () => {
        await archiveV3Creative({ ...base, creativeId: id });
        restrictSurvey();
      });

      const response = await patchV3Creative({ ...base, creativeId: id, body: patch({ name: "Renamed" }) });

      expect(response.status).toBe(422);
      expect(store.get(id)).toMatchObject({
        name: "Site feedback tab",
        surveyId: null,
        archivedAt: expect.any(Date),
      });
    });

    test("an editor still showing the survey can't link it again once it is Restricted", async () => {
      const { id } = await linkedCreative();
      // Relinked elsewhere meanwhile, which frees the survey to be restricted.
      interleave(async () => {
        await patchV3Creative({
          ...base,
          creativeId: id,
          body: patch({ destination: { type: "survey", surveyId: APP_SURVEY_ID } }),
        });
        restrictSurvey();
      });

      const response = await patchV3Creative({
        ...base,
        creativeId: id,
        body: patch({
          name: "Renamed",
          destination: { type: "survey", surveyId: LATER_RESTRICTED_SURVEY_ID },
        }),
      });

      expect(response.status).toBe(422);
      expect(await invalidParamNames(response)).toEqual(["destination.surveyId"]);
      expect(store.get(id)?.surveyId).toBe(APP_SURVEY_ID);
    });
  });

  describe("with expectedUpdatedAt", () => {
    const READ_AT = new Date("2026-10-16T09:30:00.000Z");

    /** A creative last written at `READ_AT`, so a write made now is told apart from it. */
    const createStoredCreative = async (): Promise<string> => {
      const { id } = await created(feedbackButton({ status: "inProgress" }));
      store.set(id, { ...store.get(id)!, updatedAt: READ_AT });
      return id;
    };

    test("applies the change when the creative is as the caller read it", async () => {
      const id = await createStoredCreative();

      const response = await patchV3Creative({
        ...base,
        creativeId: id,
        body: patch({ name: "Renamed", expectedUpdatedAt: READ_AT.toISOString() }),
      });

      expect(response.status).toBe(200);
      expect(store.get(id)?.name).toBe("Renamed");
    });

    test("answers 409 when it changed since, naming both times, and writes nothing", async () => {
      const id = await createStoredCreative();
      interleave(() => patchV3Creative({ ...base, creativeId: id, body: patch({ status: "paused" }) }));

      const response = await patchV3Creative({
        ...base,
        creativeId: id,
        body: patch({ name: "Renamed", expectedUpdatedAt: READ_AT.toISOString() }),
      });

      expect(response.status).toBe(409);
      expect(await readJson(response)).toMatchObject({
        code: "conflict",
        details: {
          expectedUpdatedAt: READ_AT.toISOString(),
          currentUpdatedAt: store.get(id)?.updatedAt.toISOString(),
        },
      });
      expect(store.get(id)).toMatchObject({ name: "Site feedback tab", status: "paused" });
    });

    test("a stale one fails even when the patch would change nothing", async () => {
      const id = await createStoredCreative();
      await patchV3Creative({ ...base, creativeId: id, body: patch({ status: "paused" }) });

      const response = await patchV3Creative({
        ...base,
        creativeId: id,
        body: patch({ expectedUpdatedAt: READ_AT.toISOString() }),
      });

      expect(response.status).toBe(409);
    });
  });
});

/** ENG-3998: a creative's own Custom CSS sits behind the survey CSS plan gate and the same processor. */
describe("custom CSS", () => {
  const theme = (overrides: Record<string, unknown>) => ({
    position: { desktop: { edge: "right", offset: 50 }, phone: null },
    theme: {
      customStyles: true,
      backgroundColor: null,
      textColor: null,
      borderColor: null,
      borderRadius: null,
      fontWeight: null,
      fontSize: { desktop: null, phone: null },
      paddingX: { desktop: null, phone: null },
      paddingY: { desktop: null, phone: null },
      ...overrides,
    },
  });
  const CSS = { light: ".fb-creative-button { letter-spacing: 1px; }", dark: null };

  test("is stored as written and comes back as source", async () => {
    const data = await created(feedbackButton({ styling: theme({ customCss: CSS, pageFont: true }) }));

    expect(data.styling.theme).toMatchObject({ customCss: CSS, pageFont: true });
  });

  test("adding or editing it needs the plan", async () => {
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

    const response = await createV3Creative({
      ...base,
      body: feedbackButton({ styling: theme({ customCss: CSS }) }),
    });

    expect(response.status).toBe(403);
    expect((await readJson(response)).code).toBe("custom_css_plan_required");
    expect(insertCreativeRecord).not.toHaveBeenCalled();
  });

  test("removing it, or sending it back unchanged, needs no plan", async () => {
    const { id } = await created(feedbackButton({ styling: theme({ customCss: CSS }) }));
    vi.mocked(getCustomCssPlanAllowed).mockResolvedValue(false);

    const unchanged = await patchV3Creative({
      ...base,
      creativeId: id,
      body: patch({ styling: theme({ customCss: CSS, fontWeight: 700 }) }),
    });
    const removed = await patchV3Creative({
      ...base,
      creativeId: id,
      body: patch({ styling: theme({ customCss: null }) }),
    });

    expect(unchanged.status).toBe(200);
    expect(removed.status).toBe(200);
    expect((await readCreative(removed)).styling.theme.customCss).toBeNull();
  });

  test("CSS the processor can't read answers 422 naming the field, and nothing is written", async () => {
    const { id } = await created(feedbackButton());

    const response = await patchV3Creative({
      ...base,
      creativeId: id,
      body: patch({ styling: theme({ customCss: { light: "x".repeat(25_000), dark: null } }) }),
    });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["styling.theme.customCss"]);
    expect(replaceCreativeRecord).not.toHaveBeenCalled();
  });
});

describe("archiveV3Creative and restoreV3Creative", () => {
  test("archiving keeps the status; restoring brings it back as a Draft, with its Destination", async () => {
    const { id, publishedAt } = await created(feedbackButton({ status: "inProgress" }));

    const archived = await readCreative(await archiveV3Creative({ ...base, creativeId: id }));
    const restored = await readCreative(await restoreV3Creative({ ...base, creativeId: id }));

    expect(archived).toMatchObject({ status: "inProgress", displayStatus: "archived" });
    expect(archived.archivedAt).not.toBeNull();
    expect(restored).toMatchObject({
      status: "draft",
      displayStatus: "draft",
      archivedAt: null,
      publishedAt,
      destination: { type: "survey", surveyId: APP_SURVEY_ID },
      warnings: [],
    });
  });

  test.each(["paused", "completed"] as const)(
    "a %s creative comes back as a Draft too, so it never reappears on a site by surprise",
    async (status) => {
      const { id } = await created(feedbackButton({ status: "inProgress" }));
      await patchV3Creative({ ...base, creativeId: id, body: { status } });
      await archiveV3Creative({ ...base, creativeId: id });

      const restored = await readCreative(await restoreV3Creative({ ...base, creativeId: id }));

      expect(restored).toMatchObject({ status: "draft", displayStatus: "draft" });
    }
  );

  test("a restored Draft can be published again", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));
    await archiveV3Creative({ ...base, creativeId: id });
    await restoreV3Creative({ ...base, creativeId: id });

    const response = await patchV3Creative({ ...base, creativeId: id, body: { status: "inProgress" } });

    expect(response.status).toBe(200);
    expect((await readJson(response)).data).toMatchObject({ status: "inProgress", displayStatus: "active" });
  });

  test("a creative whose survey was unlinked while archived comes back as a Draft", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));
    await archiveV3Creative({ ...base, creativeId: id });
    store.set(id, { ...store.get(id)!, surveyId: null });

    const restored = await readCreative(await restoreV3Creative({ ...base, creativeId: id }));

    expect(restored).toMatchObject({
      status: "draft",
      displayStatus: "draft",
      destination: null,
      warnings: [expect.objectContaining({ code: "destinationMissing" })],
    });
  });

  test("a survey that can no longer be a Destination is unlinked on restore, and it comes back as a Draft", async () => {
    const { id } = await created(feedbackButton({ status: "paused" }));
    await archiveV3Creative({ ...base, creativeId: id });
    store.set(id, { ...store.get(id)!, surveyId: PIN_SURVEY_ID });

    const restored = await readCreative(await restoreV3Creative({ ...base, creativeId: id }));

    expect(restored).toMatchObject({ status: "draft", destination: null });
  });

  test("a notice-only banner, which needs no Destination, comes back as a Draft too", async () => {
    const { id } = await created(banner({ status: "inProgress" }));
    await archiveV3Creative({ ...base, creativeId: id });

    const restored = await readCreative(await restoreV3Creative({ ...base, creativeId: id }));

    expect(restored).toMatchObject({ status: "draft", displayStatus: "draft" });
  });
});

describe("duplicateV3Creative", () => {
  test("copies a creative into a new, unarchived Draft created by the caller", async () => {
    const source = await created(feedbackButton({ status: "inProgress" }));
    await archiveV3Creative({ ...base, creativeId: source.id });

    const response = await duplicateV3Creative({ ...base, authentication: SESSION, creativeId: source.id });
    const data = await readCreative(response);

    expect(response.status).toBe(201);
    expect(response.headers.get("Location")).toBe(`/api/v3/creatives/${data.id}`);
    expect(data.id).not.toBe(source.id);
    expect(data).toMatchObject({
      name: "Site feedback tab (copy)",
      status: "draft",
      displayStatus: "draft",
      publishedAt: null,
      archivedAt: null,
      creator: { name: "Jane Doe" },
      content: source.content,
      styling: source.styling,
      destination: source.destination,
    });
  });

  test("leaves out a survey that can no longer be a Destination", async () => {
    const source = await created(feedbackButton());
    store.set(source.id, { ...store.get(source.id)!, surveyId: SINGLE_USE_SURVEY_ID });

    const data = await readCreative(await duplicateV3Creative({ ...base, creativeId: source.id }));

    expect(data.destination).toBeNull();
    expect(data.warnings).toEqual([expect.objectContaining({ code: "destinationMissing" })]);
  });
});

describe("deleteV3Creative", () => {
  test("deletes the creative for good", async () => {
    const { id } = await created(feedbackButton());

    const response = await deleteV3Creative({ ...base, creativeId: id });

    expect(response.status).toBe(204);
    expect((await getV3Creative({ ...base, creativeId: id })).status).toBe(403);
  });

  test("an unknown creative answers 403", async () => {
    expect((await deleteV3Creative({ ...base, creativeId: UNKNOWN_ID })).status).toBe(403);
  });
});

describe("listV3Creatives", () => {
  const list = (query: string) =>
    listV3Creatives({ ...base, searchParams: new URLSearchParams(`workspaceId=${WORKSPACE_ID}&${query}`) });

  test("passes the filters to the page query and hands back a cursor when more rows follow", async () => {
    const first = await created(feedbackButton({ name: "A" }));
    const second = await created(feedbackButton({ name: "B" }));
    vi.mocked(findCreativeRecordsPage).mockResolvedValue([store.get(first.id)!, store.get(second.id)!]);

    const response = await list(
      "limit=1&sortBy=name&filter[name][contains]=feed&filter[type][in]=feedbackButton&filter[displayStatus][in]=paused,archived&surveyId=" +
        APP_SURVEY_ID
    );
    const body: { data: { id: string }[]; meta: { nextCursor: string } } = await response.json();

    expect(response.status).toBe(200);
    expect(body.data.map(({ id }) => id)).toEqual([first.id]);
    expect(body.meta).toEqual({ limit: 1, nextCursor: expect.any(String) });
    expect(findCreativeRecordsPage).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: WORKSPACE_ID,
        sortBy: "name",
        take: 2,
        after: null,
        name: "feed",
        types: ["feedbackButton"],
        displayStatuses: ["paused", "archived"],
        surveyId: APP_SURVEY_ID,
      })
    );

    vi.mocked(findCreativeRecordsPage).mockClear();
    const next = await list(
      `limit=1&sortBy=name&filter[name][contains]=feed&filter[type][in]=feedbackButton&filter[displayStatus][in]=paused,archived&surveyId=${APP_SURVEY_ID}&cursor=${body.meta.nextCursor}`
    );
    expect(next.status).toBe(200);
    expect(findCreativeRecordsPage).toHaveBeenCalledWith(
      expect.objectContaining({ after: { value: "A", id: first.id } })
    );
  });

  test("passes the Pop-up filter to the page query", async () => {
    vi.mocked(findCreativeRecordsPage).mockResolvedValue([]);

    expect((await list(`popupId=${UNKNOWN_ID}`)).status).toBe(200);
    expect(findCreativeRecordsPage).toHaveBeenCalledWith(expect.objectContaining({ popupId: UNKNOWN_ID }));
  });

  test("the last page has no cursor", async () => {
    const only = await created(feedbackButton());
    vi.mocked(findCreativeRecordsPage).mockResolvedValue([store.get(only.id)!]);

    expect((await readJson(await list(""))).meta).toEqual({ limit: 20, nextCursor: null });
  });

  test.each([
    ["an unknown parameter", "status=draft", "status"],
    ["an unknown display status", "filter[displayStatus][in]=live", "filter[displayStatus][in].0"],
    ["a limit above the maximum", "limit=251", "limit"],
    ["a cursor that was never issued", "cursor=bm90LWEtY3Vyc29y", "cursor"],
  ])("answers 400 for %s", async (_name, query, param) => {
    const response = await list(query);

    expect(response.status).toBe(400);
    expect(await invalidParamNames(response)).toEqual([param]);
    expect(findCreativeRecordsPage).not.toHaveBeenCalled();
  });

  test("needs read access to the workspace", async () => {
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(Response.json({}, { status: 403 }));

    const response = await list("");

    expect(response.status).toBe(403);
    expect(requireV3WorkspaceAccess).toHaveBeenCalledWith(
      API_KEY,
      WORKSPACE_ID,
      "read",
      "req_1",
      base.instance
    );
    expect(findCreativeRecordsPage).not.toHaveBeenCalled();
  });
});
