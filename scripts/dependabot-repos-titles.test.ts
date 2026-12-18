import { describe, expect, test } from "vitest";
import { OLDER_SUPPORTED_LINES, REPOSITORIES, buildIssue, titlePrefixFor } from "./dependabot-to-linear.mjs";

describe("repositories and ticket titles", () => {
  const byRepo = (repo: string) => REPOSITORIES.find((c) => c.repo === repo)!;
  const ee = byRepo("formbricks/ee");

  test("formbricks keeps its bare prefix and every other repository carries its name", () => {
    expect(titlePrefixFor(byRepo("formbricks/formbricks"), 233)).toBe("[Dependabot #233]");
    expect(titlePrefixFor(ee, 233)).toBe("[Dependabot ee#233]");
    expect(titlePrefixFor(byRepo("formbricks/react-native"), 9)).toBe("[Dependabot react-native#9]");
  });

  test("the list holds exactly the ten synced repositories, without infra and license-app", () => {
    const names = REPOSITORIES.map((c) => c.repo);
    expect(names).toEqual(
      [
        "formbricks",
        "ee",
        "hub",
        "taxonomy",
        "gitops",
        "ios",
        "android",
        "flutter",
        "js",
        "react-native",
      ].map((name) => `formbricks/${name}`)
    );
    expect(names).not.toContain("formbricks/infra");
    expect(names).not.toContain("formbricks/license-app");
    // Only public repositories can be gated: the automatic token reads nothing private.
    expect(REPOSITORIES.filter((c) => c.releaseGate).map((c) => c.repo)).toEqual([
      "formbricks/formbricks",
      "formbricks/js",
    ]);
    expect(byRepo("formbricks/formbricks").releaseGate?.olderLines).toBe(OLDER_SUPPORTED_LINES);
    expect(byRepo("formbricks/js").releaseGate?.olderLines).toEqual([]);
    // `backport-X.Y` is formbricks/formbricks' security backport scope: no other gate sets the label.
    expect(REPOSITORIES.filter((c) => c.releaseGate?.backportLabel).map((c) => c.repo)).toEqual([
      "formbricks/formbricks",
    ]);
  });

  test("the ticket names the repository and links the alert there", () => {
    const issue = buildIssue(
      {
        number: 233,
        html_url: "https://evil.example/x",
        dependency: { package: { name: "ws", ecosystem: "npm" } },
        security_vulnerability: { severity: "high" },
        security_advisory: { summary: "S" },
      },
      ee
    );
    expect(issue.title.startsWith("[Dependabot ee#233] ws — S")).toBe(true);
    expect(issue.description).toContain(
      "[formbricks/ee#233](https://github.com/formbricks/ee/security/dependabot/233)"
    );
    expect(issue.description).toContain("**Repository:** `formbricks/ee`");
    expect(issue.description).not.toContain("evil.example");
  });
});
