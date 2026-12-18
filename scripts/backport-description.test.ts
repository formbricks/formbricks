import { describe, expect, test } from "vitest";
import { backportAlertRefs, backportDescription } from "./backport-description.mjs";
import { alert, releaseLine } from "./dependabot-to-linear.fixtures";
import {
  BACKPORT_TITLE_STEM,
  backportLabelFor,
  backportTitleFor,
  isBackportFor,
  releaseLineHold,
} from "./release-line-gate.mjs";

describe("backport sub-ticket", () => {
  test("names the backport label and title after the branch", () => {
    expect(backportLabelFor("release/6.2")).toBe("backport-6.2");
    expect(backportTitleFor("release/6.2", "cross-spawn")).toBe("Backport to release/6.2: cross-spawn");
  });

  test("another repository's backport names it before the line, and the two never match each other", () => {
    const js = { title: backportTitleFor("release/5.3", "[Dependabot js#7] ws", "js") };
    const formbricks = { title: backportTitleFor("release/5.3", "[Dependabot #7] ws") };

    expect(js.title).toBe("Backport to js release/5.3: [Dependabot js#7] ws");
    expect(isBackportFor(js, "release/5.3", "js")).toBe(true);
    expect(isBackportFor(js, "release/5.3")).toBe(false);
    expect(isBackportFor(formbricks, "release/5.3", "js")).toBe(false);
    expect(isBackportFor(formbricks, "release/5.3")).toBe(true);
    expect(BACKPORT_TITLE_STEM).toSatisfy(
      (stem: string) => js.title.startsWith(stem) && formbricks.title.startsWith(stem)
    );
  });

  test("the description names the parent, the branch, the versions, the range and the upstream severity", () => {
    const hold = releaseLineHold(alert(), releaseLine);
    const body = backportDescription(alert(), hold, {
      identifier: "ENG-1005",
      url: "https://linear.app/formbricks/issue/ENG-1005",
    });
    expect(body).toContain(
      "[ENG-1005](https://linear.app/formbricks/issue/ENG-1005): the Dependabot alert is fixed on `main`"
    );
    expect(body).toContain("`release/6.2` (latest release 6.2.7)");
    expect(body).toContain("`cross-spawn`");
    expect(body).toContain("`7.0.6`");
    expect(body).toContain("`>= 7.0.0, < 7.1.0` (patched in 7.1.0)");
    expect(body).toContain("**Upstream severity:** critical");
    expect(body).toContain("hygiene backport");
  });

  test("the description names the advisory range that matches the release version, not main's range", () => {
    const otherMajor = alert({
      security_vulnerability: {
        severity: "high",
        vulnerable_version_range: ">= 8.0.0, < 8.0.2",
        first_patched_version: { identifier: "8.0.2" },
      },
      security_advisory: {
        vulnerabilities: [
          {
            package: { name: "cross-spawn", ecosystem: "npm" },
            vulnerable_version_range: ">= 8.0.0, < 8.0.2",
            first_patched_version: { identifier: "8.0.2" },
          },
          {
            package: { name: "cross-spawn", ecosystem: "npm" },
            vulnerable_version_range: ">= 7.0.0, < 7.1.0",
            first_patched_version: { identifier: "7.1.0" },
          },
        ],
      },
    });
    const hold = releaseLineHold(otherMajor, releaseLine);
    const body = backportDescription(otherMajor, hold, { identifier: "ENG-1005", url: "u" });
    expect(body).toContain("`>= 7.0.0, < 7.1.0` (patched in 7.1.0)");
    expect(body).not.toContain("8.0.2");
  });

  test("an advisory range without its own patched version shows none, not main's patched version", () => {
    const other = alert({
      security_vulnerability: {
        severity: "high",
        vulnerable_version_range: ">= 8.0.0, < 8.0.2",
        first_patched_version: { identifier: "8.0.2" },
      },
      security_advisory: {
        vulnerabilities: [
          {
            package: { name: "cross-spawn", ecosystem: "npm" },
            vulnerable_version_range: ">= 8.0.0, < 8.0.2",
            first_patched_version: { identifier: "8.0.2" },
          },
          {
            package: { name: "cross-spawn", ecosystem: "npm" },
            vulnerable_version_range: ">= 7.0.0, < 8.0.0",
          },
        ],
      },
    });
    const hold = releaseLineHold(other, releaseLine);
    const body = backportDescription(other, hold, { identifier: "ENG-1005", url: "u" });
    expect(body).toContain("`>= 7.0.0, < 8.0.0` (patched in none)");
    expect(body).not.toContain("8.0.2");
  });

  test("the description lists every matching range when more than one applies", () => {
    const multi = alert({
      security_advisory: {
        vulnerabilities: [
          {
            package: { name: "cross-spawn", ecosystem: "npm" },
            vulnerable_version_range: ">= 7.0.0, < 7.1.0",
            first_patched_version: { identifier: "7.1.0" },
          },
          {
            package: { name: "cross-spawn", ecosystem: "npm" },
            vulnerable_version_range: ">= 6.0.0, < 8.0.0",
            first_patched_version: { identifier: "8.0.0" },
          },
        ],
      },
    });
    const hold = releaseLineHold(multi, releaseLine);
    const body = backportDescription(multi, hold, { identifier: "ENG-1005", url: "u" });
    expect(body).toContain("`>= 7.0.0, < 7.1.0` (patched in 7.1.0)");
    expect(body).toContain("`>= 6.0.0, < 8.0.0` (patched in 8.0.0)");
  });

  test("the description lists every alert when one sub-ticket covers several", () => {
    const hold = { branch: "release/6.2", tag: "6.2.7", pkg: "cross-spawn", versions: ["7.0.6"], ranges: [] };
    const body = backportDescription(
      alert(),
      { ...hold, ranges: [{ range: "< 7.1.0", patched: "7.1.0" }] },
      null,
      { alertRefs: ["#1001", "#1005"] }
    );
    expect(body).toContain("Hygiene backport for the Dependabot ticket:");
    expect(body).toContain("- **Dependabot alerts:** #1001, #1005");
    const single = backportDescription(
      alert(),
      { ...hold, ranges: [{ range: "< 7.1.0", patched: "7.1.0" }] },
      null
    );
    expect(single).toContain("- **Dependabot alerts:** #1005");
    expect(backportAlertRefs({ description: body })).toEqual(["#1001", "#1005"]);
    expect(backportAlertRefs({ description: single })).toEqual(["#1005"]);
  });

  test("backportAlertRefs reads nothing from a description without the alerts line", () => {
    expect(backportAlertRefs({ description: "- **Package:** `tar`\n- **Still resolved:** 7.4.3" })).toEqual(
      []
    );
    expect(backportAlertRefs({ description: undefined })).toEqual([]);
    const note = "- **Dependabot alerts:** #1005 (see ENG-7862, fixed in 6.2.11)";
    expect(backportAlertRefs({ description: note })).toEqual(["#1005"]);
  });

  test("backportAlertRefs also reads the alerts the parent title names", () => {
    expect(
      backportAlertRefs({ title: "Backport to release/6.2: [Dependabot #1005] cross-spawn — ReDoS" })
    ).toEqual(["#1005"]);
    expect(
      backportAlertRefs({
        title: "Backport to release/6.2: [Dependabot #1025, #1026] ws — DoS",
        description: "- **Dependabot alerts:** #1025",
      })
    ).toEqual(["#1025", "#1026"]);
  });

  test("backportAlertRefs keeps the repository in a reference, so js#3 is not #3", () => {
    expect(
      backportAlertRefs({
        title: "Backport to release/5.3: [Dependabot js#3] tar — traversal",
        description: "- **Dependabot alerts:** js#3, js#14",
      })
    ).toEqual(["js#3", "js#14"]);
  });
});
