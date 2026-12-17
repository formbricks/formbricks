import { afterEach, describe, expect, test, vi } from "vitest";
import {
  LINEAR_TODO_STATE_ID,
  OLDER_SUPPORTED_LINES,
  REPOSITORIES,
  buildIssue,
  fetchAllAlerts,
  loadTicketIndex,
  syncAll,
  syncRepository,
  titlePrefixFor,
} from "./dependabot-to-linear.mjs";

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

describe("syncing every repository", () => {
  afterEach(() => vi.unstubAllGlobals());
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });
  const config = (repo: string) => REPOSITORIES.find((c) => c.repo === repo)!;

  // In-memory Linear: `startsWith` filter as the real API applies it, pagination by 250.
  const linearWith = (titles: string[], backports: unknown[] = []) => {
    const created: string[] = [];
    const labelQueries: string[] = [];
    const createInputs: Record<string, unknown>[] = [];
    const issues = titles.map((title, i) => ({
      id: `id-${i}`,
      identifier: `ENG-${i}`,
      url: `https://linear.app/${i}`,
      title,
      state: { id: "s", name: "Triage", type: "triage" },
      children: { nodes: [] },
    }));
    const fetchLinear = async (init: RequestInit) => {
      const { query, variables } = JSON.parse(init.body as string);
      if (query.includes("query TicketIndex")) {
        const matching = issues.filter((i) => i.title.startsWith(variables.stem));
        const from = variables.after ? Number(variables.after) : 0;
        const nodes = matching.slice(from, from + 250);
        const next = from + 250;
        return json({
          data: {
            issues: { nodes, pageInfo: { hasNextPage: next < matching.length, endCursor: String(next) } },
          },
        });
      }
      if (query.includes("query BackportTickets")) {
        return json({
          data: { issues: { nodes: backports, pageInfo: { hasNextPage: false, endCursor: null } } },
        });
      }
      if (query.includes("query Label")) {
        labelQueries.push(variables.name);
        return json({ data: { issueLabels: { nodes: [{ id: `label:${variables.name}`, team: null }] } } });
      }
      if (query.includes("mutation CreateIssue")) {
        created.push(variables.input.title);
        createInputs.push(variables.input);
        return json({ data: { issueCreate: { success: true, issue: { identifier: "ENG-9", url: "u" } } } });
      }
      throw new Error(`unexpected Linear call: ${query.slice(0, 40)}`);
    };
    return { created, createInputs, labelQueries, fetchLinear };
  };

  const dependabotAlert = (number: number, state = "open") => ({
    number,
    state,
    dependency: {
      package: { name: "ws", ecosystem: "npm" },
      scope: "runtime",
      manifest_path: "pnpm-lock.yaml",
    },
    security_vulnerability: { severity: "high", vulnerable_version_range: "< 8.0.0" },
    security_advisory: { summary: "S" },
  });

  const stub = (alertsByRepo: Record<string, unknown>, linear: ReturnType<typeof linearWith>) => {
    const seen: { url: string; auth: string | null }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.startsWith("https://api.linear.app")) return linear.fetchLinear(init);
        seen.push({ url, auth: new Headers(init.headers).get("authorization") });
        const repo = /repos\/([^/]+\/[^/]+)\/dependabot/.exec(url)?.[1] ?? "";
        const body = alertsByRepo[repo];
        return typeof body === "number" ? json({ message: "nope" }, body) : json(body ?? []);
      })
    );
    return seen;
  };

  test("existing formbricks tickets are neither duplicated nor orphaned, and #10 is not #100", async () => {
    const linear = linearWith([
      "[Dependabot #10] ws — old", // formbricks, bare
      "[Dependabot #100] ws — other alert",
      "[Dependabot ee#10] ws — ee ticket", // another repository, same number
      "[Dependabot ee#1] x — ee",
    ]);
    stub({ "formbricks/formbricks": [dependabotAlert(10), dependabotAlert(1)] }, linear);

    const counts = await syncRepository(config("formbricks/formbricks"), "lin", "gh");

    expect(counts).toMatchObject({ skipped: 1, created: 1, failed: 0 });
    expect(linear.created).toEqual(["[Dependabot #1] ws — S"]);
  });

  test("ee#1 is not ee#10, and a formbricks ticket never matches an ee alert", async () => {
    const linear = linearWith(["[Dependabot ee#10] ws — x", "[Dependabot #1] ws — formbricks"]);
    stub({ "formbricks/ee": [dependabotAlert(1)] }, linear);

    const counts = await syncRepository(config("formbricks/ee"), "lin", "gh");

    expect(counts).toMatchObject({ created: 1, skipped: 0 });
    expect(linear.created).toEqual(["[Dependabot ee#1] ws — S"]);
  });

  test("the ticket index follows Linear's pages", async () => {
    const titles = Array.from({ length: 600 }, (_, i) => `[Dependabot ee#${i + 1}] ws — x`);
    const linear = linearWith(titles);
    stub({}, linear);

    const index = await loadTicketIndex("lin", "[Dependabot ee#");

    expect(index.size).toBe(600);
    expect(index.get("[Dependabot ee#600]")?.id).toBe("id-599");
  });

  test("a repository the token cannot read fails alone and the next one still runs", async () => {
    const linear = linearWith([]);
    stub({ "formbricks/ee": 403, "formbricks/hub": [dependabotAlert(5)] }, linear);
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    const denied = await syncRepository(config("formbricks/ee"), "lin", "gh");
    const next = await syncRepository(config("formbricks/hub"), "lin", "gh");

    expect(denied).toMatchObject({ failed: 1, created: 0 });
    expect(errors.mock.calls[0][0]).toContain("formbricks/ee");
    expect(next).toMatchObject({ failed: 0, created: 1 });
    expect(linear.created).toEqual(["[Dependabot hub#5] ws — S"]);
    errors.mockRestore();
  });

  test("the alert token goes only to api.github.com and never into the logs", async () => {
    const linear = linearWith([]);
    const seen = stub({ "formbricks/hub": [dependabotAlert(5)] }, linear);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await syncRepository(config("formbricks/hub"), "lin", "secret-gh-token");

    expect(seen.every((r) => r.url.startsWith("https://api.github.com/"))).toBe(true);
    expect(seen.every((r) => r.auth === "Bearer secret-gh-token")).toBe(true);
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret-gh-token");
    log.mockRestore();
  });

  test.each([500, 403])("a GitHub %i body that echoes the token is logged without it", async (status) => {
    const linear = linearWith([]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ message: "Bad credentials: Bearer secret-gh-token" }, status))
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});

    const counts = await syncRepository(config("formbricks/hub"), "lin", "secret-gh-token");

    expect(counts).toMatchObject({ failed: 1 });
    expect(linear.created).toEqual([]);
    expect(String(errors.mock.calls[0][0])).toContain(`GitHub API ${status}`);
    expect(String(errors.mock.calls[0][0])).toContain("Bad credentials");
    expect(JSON.stringify([errors.mock.calls, log.mock.calls])).not.toContain("secret-gh-token");
    log.mockRestore();
    errors.mockRestore();
  });

  test("a Link header that points elsewhere is not followed with the token", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json([], 200, { link: '<https://evil.example/next>; rel="next"' }))
    );
    await expect(fetchAllAlerts("formbricks/hub", "token")).rejects.toThrow("non-GitHub-API link");
  });

  test("syncAll reads the backport tickets once for every repository", async () => {
    const linear = linearWith(["[Dependabot hub#7] ws — x", "[Dependabot ee#8] ws — y"]);
    const backportReads: string[] = [];
    const inner = linear.fetchLinear;
    linear.fetchLinear = async (init: RequestInit) => {
      const { query } = JSON.parse(init.body as string);
      if (query.includes("query BackportTickets")) backportReads.push("read");
      if (query.includes("query TeamStates")) {
        return json({
          data: { team: { states: { nodes: [{ id: "d", name: "Done", type: "completed" }] } } },
        });
      }
      if (query.includes("mutation SetIssueState")) {
        return json({ data: { issueUpdate: { success: true, issue: { identifier: "ENG-1", url: "u" } } } });
      }
      return inner(init);
    };
    stub(
      { "formbricks/hub": [dependabotAlert(7, "fixed")], "formbricks/ee": [dependabotAlert(8, "fixed")] },
      linear
    );
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    const total = await syncAll([config("formbricks/hub"), config("formbricks/ee")], "lin", "gh");

    log.mockRestore();
    expect(total).toMatchObject({ closed: 2, failed: 0 });
    expect(backportReads).toHaveLength(1);
  });

  test("a failed backport read costs that repository's reconcile pass only", async () => {
    const linear = linearWith(["[Dependabot hub#7] ws — x", "[Dependabot ee#8] ws — y"]);
    let reads = 0;
    const inner = linear.fetchLinear;
    linear.fetchLinear = async (init: RequestInit) => {
      const { query } = JSON.parse(init.body as string);
      if (query.includes("query BackportTickets") && reads++ === 0) {
        return json({ errors: [{ message: "backports boom" }] });
      }
      if (query.includes("query TeamStates")) {
        return json({
          data: { team: { states: { nodes: [{ id: "d", name: "Done", type: "completed" }] } } },
        });
      }
      if (query.includes("mutation SetIssueState")) {
        return json({ data: { issueUpdate: { success: true, issue: { identifier: "ENG-1", url: "u" } } } });
      }
      return inner(init);
    };
    stub(
      { "formbricks/hub": [dependabotAlert(7, "fixed")], "formbricks/ee": [dependabotAlert(8, "fixed")] },
      linear
    );
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});

    const total = await syncAll([config("formbricks/hub"), config("formbricks/ee")], "lin", "gh");

    vi.restoreAllMocks();
    expect(total).toMatchObject({ closed: 1, failed: 1 });
    expect(reads).toBe(2);
  });

  // One fixed alert on a gated repository whose release branches all still resolve ws 7.5.0.
  const stubGated = (repo: string, tag: string, linear: ReturnType<typeof linearWith>) => {
    const urls: string[] = [];
    vi.stubEnv("GITHUB_TOKEN", "automatic");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit) => {
        if (url.startsWith("https://api.linear.app")) return linear.fetchLinear(init);
        urls.push(url);
        if (url.includes("/dependabot/alerts")) return json([dependabotAlert(7, "fixed")]);
        if (url.endsWith("/releases/latest")) return json({ tag_name: tag });
        if (url.includes("/branches/")) return json({});
        return new Response("lockfileVersion: '9.0'\n\npackages:\n\n  ws@7.5.0:\n    resolution: {}\n");
      })
    );
    vi.spyOn(console, "log").mockImplementation(() => {});
    const branches = () =>
      urls.filter((u) => u.includes("/branches/")).map((u) => decodeURIComponent(u.split("/branches/")[1]));
    return { repo: `formbricks/${repo}`, branches };
  };
  const unstubGated = () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  };

  test("js is gated on its latest release branch, and its sub-ticket carries no backport label", async () => {
    const linear = linearWith(["[Dependabot js#7] ws — x"]);
    const gated = stubGated("js", "5.3.0", linear);

    const counts = await syncRepository(config(gated.repo), "lin", "gh");

    expect(counts).toMatchObject({ held: 1, backportsOpened: 1, failed: 0 });
    expect(gated.branches()).toEqual(["release/5.3"]);
    expect(linear.created).toEqual(["Backport to js release/5.3: [Dependabot js#7] ws — x"]);
    expect(linear.labelQueries).toEqual(["security", "High"]);
    expect(linear.createInputs[0]).toMatchObject({
      parentId: "id-0",
      stateId: LINEAR_TODO_STATE_ID,
      labelIds: ["label:security", "label:High"],
    });
    const description = String(linear.createInputs[0].description);
    expect(description).toContain("in the `js` repository");
    expect(description).toContain("- **Dependabot alerts:** js#7");
    expect(description).toContain("`release/5.3` (latest release 5.3.0) still resolves a vulnerable version");
    expect(description).toContain("The latest `js` release was built from this branch");
    expect(description).not.toMatch(/deployed image|Inspector|Oneleet|Hygiene/i);
    unstubGated();
  });

  test("formbricks keeps its bare sub-ticket title, the backport label and the deployed-image text", async () => {
    const linear = linearWith(["[Dependabot #7] ws — x"]);
    const gated = stubGated("formbricks", "6.2.7", linear);

    const counts = await syncRepository(config(gated.repo), "lin", "gh", {
      now: new Date("2026-12-21T12:00:00Z"),
    });

    expect(counts).toMatchObject({ held: 1, backportsOpened: 1, failed: 0 });
    expect(gated.branches()).toEqual(["release/6.2", "release/6.1", "release/6.0"]);
    expect(linear.created).toEqual(["Backport to release/6.2: [Dependabot #7] ws — x"]);
    expect(linear.labelQueries).toEqual(["backport-6.2", "security", "High"]);
    expect(linear.createInputs[0]).toMatchObject({
      labelIds: ["label:backport-6.2", "label:security", "label:High"],
    });
    const description = String(linear.createInputs[0].description);
    expect(description).toContain("Hygiene backport for [ENG-0]");
    expect(description).toContain("Image scanners (AWS Inspector, Oneleet)");
    expect(description).toContain("deployed image");
    unstubGated();
  });

  test("a line past its end date is not read by the sync", async () => {
    const gated = stubGated("formbricks", "6.2.7", linearWith(["[Dependabot #7] ws — x"]));

    await syncRepository(config(gated.repo), "lin", "gh", { now: new Date("2026-12-22T00:00:00Z") });

    expect(gated.branches()).toEqual(["release/6.2", "release/6.1"]);
    unstubGated();
  });

  test("a js backport is matched by its js alert, never by a formbricks alert with the same number", async () => {
    const todo = { id: "t", name: "Todo", type: "unstarted" };
    const sameNumber = {
      id: "b-formbricks",
      identifier: "ENG-50",
      title: "Backport to release/5.3: [Dependabot #7] ws — formbricks",
      description: "- **Dependabot alerts:** #7",
      state: todo,
      parent: null,
    };
    const linear = linearWith(["[Dependabot js#7] ws — x"], [sameNumber]);
    stubGated("js", "5.3.0", linear);

    await syncRepository(config("formbricks/js"), "lin", "gh");
    expect(linear.created).toEqual(["Backport to js release/5.3: [Dependabot js#7] ws — x"]);
    unstubGated();

    const own = { ...sameNumber, id: "b-js", title: "Backport to js release/5.3: [Dependabot js#7] ws — x" };
    const again = linearWith(["[Dependabot js#7] ws — x"], [own]);
    stubGated("js", "5.3.0", again);

    const counts = await syncRepository(config("formbricks/js"), "lin", "gh");
    expect(counts).toMatchObject({ held: 1, backportsOpened: 0, failed: 0 });
    expect(again.created).toEqual([]);
    unstubGated();
  });

  test("a repository without a release gate closes as before and does not read branches", async () => {
    const linear = linearWith(["[Dependabot hub#7] ws — x"]);
    const seen = stub({ "formbricks/hub": [dependabotAlert(7, "fixed")] }, linear);
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    vi.stubEnv("GITHUB_TOKEN", "automatic");
    // Closing needs the done state; answer that query too.
    const base = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      if (url.startsWith("https://api.linear.app")) {
        const { query } = JSON.parse(init.body as string);
        if (query.includes("query TeamStates")) {
          return json({
            data: { team: { states: { nodes: [{ id: "d", name: "Done", type: "completed" }] } } },
          });
        }
        if (query.includes("mutation SetIssueState")) {
          return json({ data: { issueUpdate: { success: true, issue: { identifier: "ENG-1", url: "u" } } } });
        }
      }
      return base(url, init);
    });

    const counts = await syncRepository(config("formbricks/hub"), "lin", "gh");

    expect(counts).toMatchObject({ closed: 1, failed: 0 });
    expect(seen.some((r) => r.url.includes("/releases/") || r.url.includes("/branches/"))).toBe(false);
    log.mockRestore();
    vi.unstubAllEnvs();
  });

  test("syncAll keeps going when one repository throws and sums the counts", async () => {
    const linear = linearWith([]);
    stub({ "formbricks/hub": [dependabotAlert(5)] }, linear);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const exploding = {
      repo: "formbricks/ee",
      get releaseGate(): never {
        throw new Error("config exploded");
      },
    };

    const total = await syncAll([exploding, config("formbricks/hub")], "lin", "gh");

    expect(total).toMatchObject({ created: 1, failed: 1 });
    expect(linear.created).toEqual(["[Dependabot hub#5] ws — S"]);
    expect(log.mock.calls.map((c) => c[0])).toEqual(
      expect.arrayContaining([expect.stringContaining("formbricks/hub: created=1")])
    );
    spy.mockRestore();
    log.mockRestore();
  });
});
