import { describe, expect, test } from "vitest";
import { makeWorkspaceState } from "@/tests/fixtures";
import { setUpWeb, webMessages } from "@/web/tests/web-harness";

// The old JS Core warmed the renderer cache only once a survey could show to the visitor (ENG-3776). The
// web shell does that on this message.
describe("surveys.eligible", () => {
  test("setup says so when a survey can show to this visitor", async () => {
    const harness = await setUpWeb({ workspace: makeWorkspaceState() });

    expect(webMessages(harness, "surveys.eligible")).not.toHaveLength(0);
  });

  test("never sent while no survey can show", async () => {
    const harness = await setUpWeb({ workspace: makeWorkspaceState({ surveys: [] }) });

    expect(webMessages(harness, "surveys.eligible")).toHaveLength(0);
  });
});
