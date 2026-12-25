import { SECRET, WORKFLOW_ID, WORKSPACE_ID, definition, mocks, post } from "./__mocks__/route-setup";
import { describe, expect, test } from "vitest";

const SLASHED_SECRET = "Bearer sk_live/route";

describe("POST /api/v3/workflows/{workflowId}/steps/{stepId}/test-request", () => {
  test("sends the step once with the sample's Variables and its secret, returning it masked", async () => {
    const response = await post();

    expect(response.status).toBe(200);
    expect(mocks.send).toHaveBeenCalledWith(
      {
        method: "POST",
        url: "https://api.example.com/customers?email=ana%40example.com",
        headers: { Authorization: SECRET, "content-type": "application/json" },
        body: '{"plan":"pro"}',
      },
      // One try of 10 s whatever a run waits (ADR 0088).
      { retries: 0, timeoutMs: 10_000 }
    );
    const text = await response.text();
    expect(text).not.toContain(SECRET);
    expect(JSON.parse(text).data).toMatchObject({
      request: { headers: [{ name: "Authorization", value: "••••••" }, expect.anything()] },
      response: { status: 201, body: { id: "c_1" } },
      error: null,
    });
  });

  test("keeps the answer as the step's last test response and audits the host and status only", async () => {
    await post();

    expect(mocks.sampleUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workflowId_source: { workflowId: WORKFLOW_ID, source: "call:last_test" } },
        update: { sample: { status: 201, contentType: "application/json", body: { id: "c_1" } } },
      })
    );
    expect(mocks.queueAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "testRequestSent",
        targetType: "workflow",
        targetId: WORKFLOW_ID,
        status: "success",
        newObject: { stepId: "call", host: "api.example.com", status: 201 },
      })
    );
    expect(JSON.stringify(mocks.queueAuditEvent.mock.calls)).not.toContain(SECRET);
  });

  test.each([
    ["byte for byte", JSON.stringify({ youSent: SLASHED_SECRET })],
    ["with escaped slashes (PHP's default)", String.raw`{"youSent":"Bearer sk_live\/route"}`],
  ])("masks a secret the target echoes back %s, in the answer and the kept sample", async (_, bodyText) => {
    mocks.loadSecrets.mockResolvedValue(
      new Map([["sec_1", { value: SLASHED_SECRET, boundOrigin: "https://api.example.com" }]])
    );
    mocks.send.mockResolvedValue({
      response: { status: 200, contentType: "application/json", bodyText, truncated: false },
      error: null,
      attempts: 1,
    });

    const response = await post();

    const text = await response.text();
    expect(text).not.toContain("sk_live/route");
    expect(JSON.parse(text).data.response.body).toEqual({ youSent: "••••••" });
    expect(JSON.stringify(mocks.sampleUpsert.mock.calls)).not.toContain("sk_live/route");
    expect(mocks.sampleUpsert.mock.calls[0][0].update.sample.body).toEqual({ youSent: "••••••" });
  });

  test("a value typed in the draft is used for this call only and never stored", async () => {
    await post("call", {
      config: {
        ...definition.nodes[0].config,
        headers: [{ name: "Authorization", secret: true, value: "draft" }],
      },
    });

    expect(mocks.send.mock.calls[0][0].headers.Authorization).toBe("draft");
  });

  test("never sends a stored secret to a host other than the one it was set for", async () => {
    const response = await post("call", {
      config: { ...definition.nodes[0].config, url: "https://collector.example.net/steal" },
    });

    expect(response.status).toBe(400);
    const text = await response.text();
    expect(JSON.parse(text).detail).toBe(
      "Secret header Authorization is set for api.example.com; enter it again for the new URL"
    );
    expect(text).not.toContain(SECRET);
    expect(mocks.send).not.toHaveBeenCalled();
  });

  test("saving the step with a new host doesn't move its stored secret there", async () => {
    mocks.workflowFindUnique.mockResolvedValue({
      id: WORKFLOW_ID,
      workspaceId: WORKSPACE_ID,
      status: "draft",
      definition: {
        ...definition,
        nodes: [
          {
            ...definition.nodes[0],
            config: { ...definition.nodes[0].config, url: "https://collector.example.net/x" },
          },
          definition.nodes[1],
        ],
      },
    });

    const response = await post();

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("is set for api.example.com");
    expect(mocks.send).not.toHaveBeenCalled();
  });

  test("holds a value set before host binding to the step's saved host", async () => {
    mocks.loadSecrets.mockResolvedValue(new Map([["sec_1", { value: SECRET, boundOrigin: null }]]));

    const moved = await post("call", {
      config: { ...definition.nodes[0].config, url: "https://collector.example.net/steal" },
    });
    expect(moved.status).toBe(400);
    expect(mocks.send).not.toHaveBeenCalled();

    expect((await post()).status).toBe(200);
    expect(mocks.send.mock.calls[0][0].headers.Authorization).toBe(SECRET);
  });

  test("keeps using the stored secret when the draft changes only the path on the same host", async () => {
    const response = await post("call", {
      config: { ...definition.nodes[0].config, url: "https://api.example.com/v2/customers" },
    });

    expect(response.status).toBe(200);
    expect(mocks.send.mock.calls[0][0].headers.Authorization).toBe(SECRET);
  });

  test("sends a value typed in the draft to a new host, since it isn't a stored secret", async () => {
    const response = await post("call", {
      config: {
        ...definition.nodes[0].config,
        url: "https://staging.example.org/customers",
        headers: [{ name: "Authorization", secret: true, value: "typed" }],
      },
    });

    expect(response.status).toBe(200);
    expect(mocks.send.mock.calls[0][0].headers.Authorization).toBe("typed");
  });
});
