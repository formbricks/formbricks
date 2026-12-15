import { afterEach, describe, expect, test, vi } from "vitest";
import { makeSurvey, makeWorkspaceState } from "@/tests/fixtures";
import { type THarness, createHarness, createSetUpHarness } from "@/tests/harness";

/*
 * Moved from packages/js-core/src/lib/survey/tests/embedded-data.test.ts, driven through the
 * `setEmbeddedData` / `clearEmbeddedData` commands. The bag shows on the next survey's
 * `hiddenFieldsRecord`; the debug trace shows in `log` messages.
 *
 * Changed for the bridge (ENG-7623 #7): a call whose argument isn't an object is answered with
 * `invalid_input` by the bridge before it reaches the bag, and "a key that evaluated to `undefined`" has
 * no JSON form, so the shell sends no command for it.
 */

afterEach(() => {
  vi.useRealTimers();
});

const setUp = () => createSetUpHarness({ workspace: makeWorkspaceState({ surveys: [makeSurvey()] }) });

const set = (harness: THarness, data: Record<string, unknown>) => harness.run("setEmbeddedData", { data });

/** The bag as the next survey gets it. */
const bagOnNextShow = async (harness: THarness, hiddenFields?: Record<string, unknown>) => {
  await harness.run("track", { code: "checkout", ...(hiddenFields && { properties: { hiddenFields } }) });
  const show = harness.messages("survey.show").at(-1);
  harness.receive({ type: "survey.closed", id: show?.id });
  await harness.settle();
  return show?.props.hiddenFieldsRecord;
};

describe("the Embedded Data bag", () => {
  test("merges instead of replacing; last write wins per key", async () => {
    const harness = await setUp();
    await set(harness, { plan: "free", pageType: "product" });
    await set(harness, { plan: "pro" });

    expect(await bagOnNextShow(harness)).toEqual({ plan: "pro", pageType: "product" });
  });

  test("null drops a key", async () => {
    const harness = await setUp();
    await set(harness, { plan: "pro", pageType: "product" });
    await set(harness, { plan: null });

    expect(await bagOnNextShow(harness)).toEqual({ pageType: "product" });
  });

  test("clearEmbeddedData with a key removes it, without one removes everything", async () => {
    const harness = await setUp();
    await set(harness, { plan: "pro", pageType: "product" });

    await harness.run("clearEmbeddedData", { key: "plan" });
    expect(await bagOnNextShow(harness)).toEqual({ pageType: "product" });

    await harness.run("clearEmbeddedData");
    expect(await bagOnNextShow(harness)).toEqual({});
  });

  test("a __proto__ key is kept as data", async () => {
    const harness = await setUp();
    await harness.run("setEmbeddedData", JSON.parse('{"data":{"__proto__":"x"}}'));

    expect(await bagOnNextShow(harness)).toEqual(JSON.parse('{"__proto__":"x"}'));
  });

  test("works before setup, with no network and nothing saved", async () => {
    const harness = await createHarness();
    harness.start();

    expect(await harness.run("setEmbeddedData", { data: { plan: "pro" } })).toMatchObject({ ok: true });
    expect(await harness.run("clearEmbeddedData", { key: "plan" })).toMatchObject({ ok: true });

    expect(harness.requests()).toEqual([]);
    expect(harness.messages("storage.save")).toEqual([]);
  });

  test("an argument that isn't an object is refused and leaves the bag as it was", async () => {
    const harness = await setUp();
    await set(harness, { plan: "pro" });

    for (const data of [null, "plan", ["a", "b"]]) {
      expect(await harness.run("setEmbeddedData", { data })).toMatchObject({
        error: { code: "invalid_input" },
      });
    }

    expect(await bagOnNextShow(harness)).toEqual({ plan: "pro" });
  });
});

describe("the bag on a shown survey", () => {
  test("the track call's hidden fields win over the bag, whatever the case of the key", async () => {
    const harness = await setUp();
    await set(harness, { Plan: "ambient", pageType: "product" });

    expect(await bagOnNextShow(harness, { plan: "explicit" })).toEqual({
      plan: "explicit",
      pageType: "product",
    });
  });

  test("with no hidden fields the bag passes through as it is", async () => {
    const harness = await setUp();
    await set(harness, { plan: "pro" });

    expect(await bagOnNextShow(harness)).toEqual({ plan: "pro" });
  });
});

describe("the debug trace, the bag's only feedback", () => {
  test("a set logs the keys it set and what the bag holds, never the values", async () => {
    const harness = await setUp();

    await set(harness, { plan: "pro", hashed_email: "s3cret-hash" });

    const [message] = harness.logs("debug").filter((line) => line.startsWith("setEmbeddedData"));
    expect(message).toContain("set [plan, hashed_email]");
    expect(message).toContain("the bag now holds [plan, hashed_email]");
    expect(message).not.toContain("pro");
    expect(message).not.toContain("s3cret-hash");
  });

  test("a null removal shows as removed; a null for an absent key doesn't", async () => {
    const harness = await setUp();
    await set(harness, { plan: "pro" });

    await set(harness, { plan: null, missing: null, pageType: "product" });

    const message = harness
      .logs("debug")
      .filter((line) => line.startsWith("setEmbeddedData"))
      .at(-1);
    expect(message).toContain("set [pageType]");
    expect(message).toContain("removed [plan]");
    expect(message).not.toContain("missing");
  });

  test("clearEmbeddedData traces both forms, and says when a key wasn't there", async () => {
    const harness = await setUp();
    await set(harness, { plan: "pro", pageType: "product" });

    await harness.run("clearEmbeddedData", { key: "plan" });
    await harness.run("clearEmbeddedData", { key: "absent" });
    await harness.run("clearEmbeddedData");

    const lines = harness.logs("debug").filter((line) => line.startsWith("clearEmbeddedData"));
    expect(lines[0]).toContain('removed "plan"');
    expect(lines[1]).toContain('"absent" was not in the bag');
    expect(lines[2]).toContain("cleared the whole bag (1 keys)");
  });
});
