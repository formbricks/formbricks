import { expect, test } from "vitest";
import { TopicDraftAttempts } from "./draft-attempts";

test("a lost Apply request retains its identity, while an explicit catch-up retry gets a new identity", () => {
  const attempts = new TopicDraftAttempts();
  const ready = { draft: { id: crypto.randomUUID() }, job: { id: crypto.randomUUID() } };
  const first = attempts.decision("apply", ready);
  expect(attempts.decision("apply", ready)).toBe(first);

  // A terminal catch-up returns the same draft to ready with its new job attached.
  const retry = { ...ready, job: { id: crypto.randomUUID() } };
  const second = attempts.decision("apply", retry);
  expect(second).not.toBe(first);
  expect(attempts.decision("apply", retry)).toBe(second);
  expect(attempts.decision("discard", retry)).toBe(attempts.decision("discard", ready));
});
