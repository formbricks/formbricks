import { afterEach, describe, expect, test, vi } from "vitest";
import { PRODUCT_BACKPORT, backportDescription } from "./backport-description.mjs";
import { OLDER_SUPPORTED_LINES, supportedOlderLines } from "./dependabot-repos.mjs";
import { alert, json, lockfile, releaseLine, withOlder } from "./dependabot-to-linear.fixtures";
import {
  loadReleaseLine,
  mergedOlderExposures,
  olderLineExposures,
  releaseLineHold,
} from "./release-line-gate.mjs";

// Older supported lines are read only to name them in the backport sub-ticket's text, as information.
describe("older supported lines", () => {
  test("olderLineExposures names every older line still in range and none that are clean", () => {
    const line = withOlder(["release/6.1", "7.0.6"], ["release/6.0", "7.1.2"]);
    expect(olderLineExposures(alert(), line)).toEqual([{ branch: "release/6.1", versions: ["7.0.6"] }]);
    expect(olderLineExposures(alert({ state: "dismissed" }), line)).toEqual([]);
    expect(olderLineExposures(alert(), null)).toEqual([]);
  });

  test("mergedOlderExposures joins the group's alerts per older line", () => {
    const line = withOlder(["release/6.1", "7.0.6"]);
    const holds = [alert({ number: 1001 }), alert()].map((a) => ({
      alert: a,
      hold: releaseLineHold(a, line),
    }));
    expect(mergedOlderExposures(holds, line)).toEqual([{ branch: "release/6.1", versions: ["7.0.6"] }]);
  });

  test("the description names older supported lines still in range as information only", () => {
    const hold = releaseLineHold(alert(), releaseLine);
    const body = backportDescription(
      alert(),
      hold,
      { identifier: "ENG-1005", url: "u" },
      {
        older: [{ branch: "release/6.1", versions: ["7.0.6"] }],
      }
    );
    expect(body).toContain("Still in range on older supported lines (information only; no sub-ticket):");
    expect(body).toContain("`release/6.1` (`7.0.6`)");
    expect(body).toContain("security owner's call");
    expect(body).toContain("Image scanners (AWS Inspector, Oneleet)");
  });

  test("an SDK's description names the repository and leaves out the deployed image", () => {
    const hold = releaseLineHold(alert(), releaseLine);
    const shape = { ...PRODUCT_BACKPORT, repoName: "js", deployedImage: false };
    const body = backportDescription(
      alert(),
      hold,
      { identifier: "ENG-7", url: "u" },
      {
        alertRefs: ["js#7"],
        shape,
      }
    );
    expect(body).toContain("Backport for [ENG-7](u) in the `js` repository");
    expect(body).toContain("- **Dependabot alerts:** js#7");
    expect(body).toContain("The latest `js` release was built from this branch");
    expect(body).not.toContain("Image scanners");
  });
});

describe("loadReleaseLine reads the older lines", () => {
  afterEach(() => vi.unstubAllGlobals());

  test("loadReleaseLine reads the older branches, skips a missing one, and drops the deployed one", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith("/releases/latest")) return json({ tag_name: "6.2.7" });
      if (url.endsWith("/branches/release%2F6.0")) return json({}, 404);
      if (url.includes("/branches/")) return json({});
      return new Response(lockfile);
    });
    vi.stubGlobal("fetch", fetchMock);

    const line = await loadReleaseLine("formbricks/formbricks", "token", [
      "release/6.2",
      "release/6.1",
      "release/6.0",
    ]);

    expect(line?.older.map((o: { branch: string }) => o.branch)).toEqual(["release/6.1"]);
    const urls = fetchMock.mock.calls.map((c) => c[0]);
    expect(urls.filter((u) => u.includes("/contents/"))).toHaveLength(2);
  });

  test("an error reading an older branch is counted and does not stop the deployed line", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/releases/latest")) return json({ tag_name: "6.2.7" });
        if (url.endsWith("/branches/release%2F6.1")) return json({}, 502);
        return url.includes("/branches/") ? json({}) : new Response(lockfile);
      })
    );

    const line = await loadReleaseLine("formbricks/formbricks", "token", ["release/6.1", "release/6.0"]);

    expect(line?.olderUnread).toEqual(["release/6.1"]);
    expect(line?.older.map((o: { branch: string }) => o.branch)).toEqual(["release/6.0"]);
    expect(line?.branch).toBe("release/6.2");
    error.mockRestore();
  });
});

describe("older supported lines list", () => {
  test("names 6.2, 6.1 and 6.0 with their end dates, without out-of-support 5.4", () => {
    expect(OLDER_SUPPORTED_LINES).toEqual([
      { branch: "release/6.2", supportedUntil: "2027-02-13" },
      { branch: "release/6.1", supportedUntil: "2027-01-19" },
      { branch: "release/6.0", supportedUntil: "2026-12-21" },
    ]);
  });

  test.each([
    ["the day before its end date", "2026-12-20T23:59:59Z", ["release/6.2", "release/6.1", "release/6.0"]],
    ["on its end date", "2026-12-21T23:59:59Z", ["release/6.2", "release/6.1", "release/6.0"]],
    ["the day after its end date", "2026-12-22T00:00:00Z", ["release/6.2", "release/6.1"]],
    ["after every end date", "2027-02-14T00:00:00Z", []],
  ])("a line is read %s", (_name, now, branches) => {
    expect(supportedOlderLines(OLDER_SUPPORTED_LINES, new Date(now))).toEqual(branches);
  });

  test("a line with no known end date is always read", () => {
    const lines = [{ branch: "release/9.9", supportedUntil: null }];
    expect(supportedOlderLines(lines, new Date("2099-01-01T00:00:00Z"))).toEqual(["release/9.9"]);
  });
});
