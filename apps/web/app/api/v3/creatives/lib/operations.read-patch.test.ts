import {
  ACTION_CLASS_ID,
  API_KEY,
  OTHER_ACTION_CLASS_ID,
  RESTRICTED_SURVEY_ID,
  UNKNOWN_ID,
  WORKSPACE_ID,
  base,
  created,
  feedbackButton,
  grantReadOnlyAccess,
  hoursFromNow,
  invalidParamNames,
  patch,
  readCreative,
  store,
} from "./__mocks__/operations-setup";
import { describe, expect, test, vi } from "vitest";
import { requireV3WorkspaceAccess } from "@/app/api/v3/lib/auth";
import { replaceCreativeRecord } from "@/modules/ee/creatives/lib/repository";
import { archiveV3Creative, getV3Creative, patchV3Creative } from "./operations";
import { ZV3CreateCreativeBody, ZV3PatchCreativeBody } from "./schemas";

describe("the route schemas", () => {
  test("refuse Show when conditions the shared rules reject, naming the condition", () => {
    const result = ZV3CreateCreativeBody.safeParse({
      workspaceId: WORKSPACE_ID,
      name: "Tab",
      type: "feedbackButton",
      content: { label: { "en-US": "Feedback" }, icon: null },
      distribution: {
        showOn: "pageView",
        triggers: [],
        conditions: {
          id: "k3m9q2w7e5r1t8y4u6i0o2p5",
          connector: "and",
          conditions: [
            {
              id: "x8c2v6b4n1m7q9w3e5r0t2y6",
              leftOperand: { type: "device", value: "deviceType" },
              operator: "contains",
              rightOperand: { type: "static", value: "phone" },
            },
          ],
        },
        displayPercentage: null,
      },
    });

    expect(result.success).toBe(false);
    expect(result.error?.issues.map(({ path }) => path.slice(0, 2))).toEqual([
      ["distribution", "conditions"],
    ]);
  });

  test("refuse NULL bytes anywhere in a body, which PostgreSQL can't store", () => {
    expect(ZV3PatchCreativeBody.safeParse({ name: "Tab\u0000" }).success).toBe(false);
  });
});

describe("getV3Creative", () => {
  test("reads a creative through its own workspace, with read access", async () => {
    const { id } = await created(feedbackButton());
    vi.mocked(requireV3WorkspaceAccess).mockClear();

    const response = await getV3Creative({ ...base, creativeId: id });

    expect(response.status).toBe(200);
    expect((await readCreative(response)).id).toBe(id);
    expect(requireV3WorkspaceAccess).toHaveBeenCalledWith(
      API_KEY,
      WORKSPACE_ID,
      "read",
      "req_1",
      base.instance
    );
  });

  test("an unknown creative answers the same 403 as one the caller can't see", async () => {
    const { id } = await created(feedbackButton());
    const unknown = await getV3Creative({ ...base, creativeId: UNKNOWN_ID });
    vi.mocked(requireV3WorkspaceAccess).mockResolvedValue(
      Response.json({ code: "forbidden" }, { status: 403 })
    );
    const hidden = await getV3Creative({ ...base, creativeId: id });

    expect(unknown.status).toBe(403);
    expect(hidden.status).toBe(403);
    expect(requireV3WorkspaceAccess).toHaveBeenCalledTimes(2);
  });
});

describe("patchV3Creative", () => {
  test("replaces each group it sends whole and leaves the others alone", async () => {
    const original = await created(
      feedbackButton({
        distribution: {
          showOn: "action",
          triggers: [{ actionClassId: ACTION_CLASS_ID }, { actionClassId: OTHER_ACTION_CLASS_ID }],
          conditions: null,
          displayPercentage: 25,
        },
        schedule: { startAt: hoursFromNow(1), endAt: null },
      })
    );

    const response = await patchV3Creative({
      ...base,
      creativeId: original.id,
      body: patch({
        name: "Renamed",
        distribution: {
          showOn: "action",
          triggers: [{ actionClassId: OTHER_ACTION_CLASS_ID }],
          conditions: null,
          displayPercentage: null,
        },
      }),
    });
    const data = await readCreative(response);

    expect(response.status).toBe(200);
    expect(data.name).toBe("Renamed");
    expect(data.distribution).toEqual({
      showOn: "action",
      triggers: [{ actionClassId: OTHER_ACTION_CLASS_ID }],
      conditions: null,
      displayPercentage: null,
      delaySeconds: 0,
    });
    expect(data.schedule).toEqual(original.schedule);
    expect(data.content).toEqual(original.content);
    expect(data.destination).toEqual(original.destination);
  });

  test("changes Use browser language by default only when it is sent", async () => {
    const { id } = await created(feedbackButton({ autoSelectLanguage: true }));
    const patchAndRead = async (body: Record<string, unknown>) =>
      readCreative(await patchV3Creative({ ...base, creativeId: id, body: patch(body) }));

    expect((await patchAndRead({ name: "Renamed" })).autoSelectLanguage).toBe(true);
    expect((await patchAndRead({ autoSelectLanguage: false })).autoSelectLanguage).toBe(false);
  });

  test("refuses content or styling of the other type: a creative's type never changes", async () => {
    const { id } = await created(feedbackButton());

    const response = await patchV3Creative({
      ...base,
      creativeId: id,
      body: patch({
        content: {
          message: { "en-US": [{ text: "Hi" }] },
          button: null,
          dismissible: false,
          accessibleName: null,
        },
        styling: {
          position: { desktop: { placement: "bottom", layout: "overlay" }, phone: null },
          theme: {
            customStyles: false,
            backgroundColor: null,
            textColor: null,
            borderColor: null,
            fontWeight: null,
            fontSize: { desktop: null, phone: null },
            paddingX: { desktop: null, phone: null },
            paddingY: { desktop: null, phone: null },
          },
        },
      }),
    });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["content", "styling"]);
    expect(replaceCreativeRecord).not.toHaveBeenCalled();
  });

  test("publishes, pauses, closes and reopens through status, keeping the first publish time", async () => {
    const { id } = await created(feedbackButton());
    const statusAfter = async (status: string) => {
      const response = await patchV3Creative({ ...base, creativeId: id, body: patch({ status }) });
      expect(response.status).toBe(200);
      return readCreative(response);
    };

    const published = await statusAfter("inProgress");
    const paused = await statusAfter("paused");
    const closed = await statusAfter("completed");
    const reopened = await statusAfter("inProgress");

    expect([published, paused, closed, reopened].map(({ displayStatus }) => displayStatus)).toEqual([
      "active",
      "paused",
      "closed",
      "active",
    ]);
    expect(reopened.publishedAt).toBe(published.publishedAt);
  });

  test("a published creative can't go back to Draft", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));

    const response = await patchV3Creative({ ...base, creativeId: id, body: patch({ status: "draft" }) });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["status"]);
  });

  test("checks the publish rules against the creative as it would be after the change", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));

    const response = await patchV3Creative({ ...base, creativeId: id, body: patch({ destination: null }) });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["destination"]);
  });

  describe("taking down a creative that no longer meets the publish rules", () => {
    const statusChange = async (id: string, body: Record<string, unknown>) => {
      const response = await patchV3Creative({ ...base, creativeId: id, body: patch(body) });
      return { status: response.status, invalidParams: response.ok ? [] : await invalidParamNames(response) };
    };

    test("pauses or closes one whose last action was deleted, but doesn't resume it", async () => {
      const { id } = await created(
        feedbackButton({
          status: "inProgress",
          distribution: {
            showOn: "action",
            triggers: [{ actionClassId: ACTION_CLASS_ID }],
            conditions: null,
            displayPercentage: null,
          },
        })
      );
      // Deleting the action cascades to the creative's trigger.
      store.set(id, { ...store.get(id)!, triggers: [] });

      expect(await statusChange(id, { status: "paused" })).toEqual({ status: 200, invalidParams: [] });
      expect(await statusChange(id, { status: "completed" })).toEqual({ status: 200, invalidParams: [] });
      expect(await statusChange(id, { status: "inProgress" })).toEqual({
        status: 422,
        invalidParams: ["distribution.triggers"],
      });
    });

    test("closes one whose survey was unlinked, but doesn't reopen it", async () => {
      const { id } = await created(feedbackButton({ status: "inProgress" }));
      // The archive purge unlinks every creative of the survey it deletes.
      store.set(id, { ...store.get(id)!, surveyId: null });

      expect(await statusChange(id, { status: "completed" })).toEqual({ status: 200, invalidParams: [] });
      expect(await statusChange(id, { status: "inProgress" })).toEqual({
        status: 422,
        invalidParams: ["destination"],
      });
    });

    test("still checks a change made alongside, and a Draft being paused, which publishes it", async () => {
      const { id: published } = await created(feedbackButton({ status: "inProgress" }));
      store.set(published, { ...store.get(published)!, surveyId: null });
      const { id: draft } = await created(feedbackButton({ destination: null }));

      expect(await statusChange(published, { status: "paused", name: "Renamed" })).toEqual({
        status: 422,
        invalidParams: ["destination"],
      });
      expect(await statusChange(draft, { status: "paused" })).toEqual({
        status: 422,
        invalidParams: ["destination"],
      });
    });
  });

  test("checks a survey being linked, but not one already linked when something else changes", async () => {
    const { id } = await created(feedbackButton({ status: "inProgress" }));
    const relink = await patchV3Creative({
      ...base,
      creativeId: id,
      body: patch({ destination: { type: "survey", surveyId: RESTRICTED_SURVEY_ID } }),
    });
    // The stored survey turns Restricted afterwards (it can't through the app, but a stored link must
    // never block an unrelated edit); the resource warns instead.
    store.set(id, { ...store.get(id)!, surveyId: RESTRICTED_SURVEY_ID });
    const rename = await patchV3Creative({ ...base, creativeId: id, body: patch({ name: "Renamed" }) });

    expect(relink.status).toBe(422);
    expect(await invalidParamNames(relink)).toEqual(["destination.surveyId"]);
    expect(rename.status).toBe(200);
    expect((await readCreative(rename)).warnings).toEqual([
      expect.objectContaining({ code: "destinationNotAllowed" }),
    ]);
  });

  test("an archived creative is read-only until restored", async () => {
    const { id } = await created(feedbackButton());
    await archiveV3Creative({ ...base, creativeId: id });

    const response = await patchV3Creative({ ...base, creativeId: id, body: patch({ name: "Renamed" }) });

    expect(response.status).toBe(422);
    expect(await invalidParamNames(response)).toEqual(["archivedAt"]);
  });

  test("an empty patch changes nothing", async () => {
    const original = await created(feedbackButton());

    const response = await patchV3Creative({ ...base, creativeId: original.id, body: patch({}) });

    expect(response.status).toBe(200);
    expect((await readCreative(response)).updatedAt).toBe(original.updatedAt);
    expect(replaceCreativeRecord).not.toHaveBeenCalled();
  });

  test("needs read/write access", async () => {
    const { id } = await created(feedbackButton());
    grantReadOnlyAccess();

    const response = await patchV3Creative({ ...base, creativeId: id, body: patch({ name: "Renamed" }) });

    expect(response.status).toBe(403);
    expect(replaceCreativeRecord).not.toHaveBeenCalled();
  });
});
