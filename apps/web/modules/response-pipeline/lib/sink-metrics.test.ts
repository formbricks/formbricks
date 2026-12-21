import { beforeEach, describe, expect, test, vi } from "vitest";

const { record } = vi.hoisted(() => ({ record: vi.fn() }));

vi.mock("@opentelemetry/api", () => ({
  metrics: { getMeter: () => ({ createHistogram: () => ({ record }) }) },
}));

const { measurePipelineSink } = await import("./sink-metrics");

describe("measurePipelineSink", () => {
  beforeEach(() => {
    record.mockClear();
  });

  test("records a sink that resolves as a success and returns its result", async () => {
    await expect(measurePipelineSink("slack", () => Promise.resolve("sent"))).resolves.toBe("sent");

    expect(record).toHaveBeenCalledWith(expect.any(Number), { sink: "slack", outcome: "success" });
  });

  test("records a result the sink reports as failed", async () => {
    await measurePipelineSink(
      "follow_ups",
      () => Promise.resolve({ ok: false }),
      (result) => (result.ok ? "success" : "failure")
    );

    expect(record).toHaveBeenCalledWith(expect.any(Number), { sink: "follow_ups", outcome: "failure" });
  });

  test("records no sample for a sink that had nothing to send", async () => {
    await measurePipelineSink(
      "meter_event",
      () => Promise.resolve("skipped" as const),
      (result) => result
    );

    expect(record).not.toHaveBeenCalled();
  });

  test("records a throw as a failure and rethrows it", async () => {
    const error = new Error("smtp down");

    await expect(
      measurePipelineSink("notification_emails", () => Promise.reject(error))
    ).rejects.toBe(error);

    expect(record).toHaveBeenCalledWith(expect.any(Number), {
      sink: "notification_emails",
      outcome: "failure",
    });
  });
});
