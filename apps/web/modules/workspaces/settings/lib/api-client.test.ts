import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { jsonResponse as json, requestJsonBody, routeFetch } from "@/modules/api/lib/hook-test-utils";
import { V3ApiError } from "@/modules/api/lib/v3-client";
import { deleteWorkspaceWithConfirmation, patchWorkspaceSettings } from "./api-client";

const WORKSPACE_ID = "clws111111111111111111111";
const URL = `/api/internal/workspaces/${WORKSPACE_ID}`;

const sentBody = () => requestJsonBody(vi.mocked(global.fetch).mock.calls[0][1]);

describe("workspace settings API client", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("PATCHes only the fields a form changes", async () => {
    routeFetch({ [`PATCH ${URL}`]: [json({ data: { id: WORKSPACE_ID, name: "Acme" } })] });

    const updated = await patchWorkspaceSettings(WORKSPACE_ID, { placement: "center", overlay: "dark" });

    expect(updated).toEqual({ id: WORKSPACE_ID, name: "Acme" });
    expect(sentBody()).toEqual({ placement: "center", overlay: "dark" });
  });

  test("surfaces a conflict as the server's message", async () => {
    const detail = "A workspace with this name already exists in your organization";
    routeFetch({ [`PATCH ${URL}`]: [json({ status: 409, detail }, 409)] });

    const failure = patchWorkspaceSettings(WORKSPACE_ID, { name: "Acme" });

    await expect(failure).rejects.toBeInstanceOf(V3ApiError);
    await expect(failure).rejects.toMatchObject({ status: 409, detail });
  });

  test("POSTs a deletion with the typed name and answers the next destination", async () => {
    const destination = {
      workspaceId: "clws222222222222222222222",
      path: "/workspaces/clws222222222222222222222/",
    };
    routeFetch({ [`POST ${URL}/deletions`]: [json({ data: { destination } })] });

    const timeout = vi.spyOn(AbortSignal, "timeout");

    expect(await deleteWorkspaceWithConfirmation(WORKSPACE_ID, "Acme")).toEqual({ destination });
    expect(sentBody()).toEqual({ confirmationName: "Acme" });
    // A large workspace's cascade can outlast any client timeout; the client waits for the answer.
    expect(timeout).not.toHaveBeenCalled();
  });
});
