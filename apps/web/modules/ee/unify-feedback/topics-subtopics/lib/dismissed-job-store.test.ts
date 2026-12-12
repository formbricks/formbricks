/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, test, vi } from "vitest";
import { dismissTopicJob, readDismissedTopicJob, subscribeToDismissedTopicJob } from "./dismissed-job-store";

describe("dismissed job store", () => {
  afterEach(() => window.localStorage.clear());

  test("remembers the dismissed job per dataset", () => {
    expect(readDismissedTopicJob("dataset-a")).toBeNull();
    dismissTopicJob("dataset-a", "job-1");
    expect(readDismissedTopicJob("dataset-a")).toBe("job-1");
    expect(readDismissedTopicJob("dataset-b")).toBeNull();
  });

  test("tells subscribers on this page, and stops once unsubscribed", () => {
    const onChange = vi.fn();
    const unsubscribe = subscribeToDismissedTopicJob(onChange);
    dismissTopicJob("dataset-a", "job-1");
    expect(onChange).toHaveBeenCalledOnce();
    unsubscribe();
    dismissTopicJob("dataset-a", "job-2");
    expect(onChange).toHaveBeenCalledOnce();
  });
});
