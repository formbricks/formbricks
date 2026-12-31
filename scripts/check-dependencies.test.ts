import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  PR_BODY_PATTERNS,
  checkAllowlist,
  checkPullRequest,
  collectProductionDependencies,
  findWorkspaceAliases,
  isNewDependencyBoxTicked,
  parseWorkspaceGlobs,
  stripHtmlComments,
} from "./check-dependencies.mjs";

const manifests = [
  {
    dir: "apps/web",
    manifest: {
      dependencies: { next: "16.0.0", "@formbricks/logger": "workspace:*" },
      optionalDependencies: { sharp: "0.34.0" },
      devDependencies: { vitest: "4.0.0" },
      peerDependencies: { react: "19.0.0", "react-dom": "19.0.0" },
      peerDependenciesMeta: { react: { optional: false } },
    },
  },
  {
    dir: "packages/ui",
    manifest: {
      peerDependencies: { react: "19.0.0", "@types/react": "19.0.0" },
      peerDependenciesMeta: { "@types/react": { optional: true } },
      devDependencies: { react: "19.0.0" },
    },
  },
  { dir: "packages/logger", manifest: { dependencies: { pino: "10.0.0" } } },
  { dir: "packages/types", manifest: { devDependencies: { zod: "4.0.0" } } },
];

const allowlist = {
  packages: {
    "apps/web": {
      next: "The app framework",
      sharp: "Resizes uploaded images",
      react: "Renders the UI",
      "react-dom": "Renders the UI to the DOM",
    },
    "packages/logger": { pino: "Structured server logs" },
  },
};

const tickedBody = `## Merge danger

- [ ] This PR contains breaking changes
- [x] This PR adds a production dependency

Why: sharp resizes uploads; nothing we ship does that.`;

describe("collectProductionDependencies", () => {
  test("takes dependencies, optionalDependencies and peers, skipping workspace links and dev entries", () => {
    expect(collectProductionDependencies(manifests)).toEqual(
      new Map([
        ["apps/web", new Set(["next", "sharp", "react", "react-dom"])],
        ["packages/logger", new Set(["pino"])],
      ])
    );
  });
});

test("leaves out a peer the package also installs as a dev dependency, and an optional one", () => {
  expect(collectProductionDependencies(manifests).has("packages/ui")).toBe(false);
});

test("counts an npm: alias as the package it installs, so the alias name can't vouch for it", () => {
  const production = collectProductionDependencies([
    {
      dir: "apps/web",
      manifest: {
        dependencies: { next: "npm:not-next@1.0.0", ui: "npm:@scope/ui@^2.0.0", bare: "npm:unpinned" },
        optionalDependencies: { sharp: "npm:not-sharp@1.0.0" },
      },
    },
  ]);
  expect(production).toEqual(
    new Map([["apps/web", new Set(["not-next", "@scope/ui", "unpinned", "not-sharp"])]])
  );
  expect(checkAllowlist(production, { packages: { "apps/web": { next: "The app framework" } } })).toContain(
    'apps/web: "not-next" is a production dependency but is not in production-dependencies.json.'
  );
});

test("refuses npm: aliases in the workspace catalog and overrides, ignoring comments", () => {
  const messages = findWorkspaceAliases(`packages:
  - apps/*
# npm: in a comment is fine
catalog:
  zod: 4.0.0 # was npm:zod@3
  ms: npm:not-ms@1.0.0
overrides:
  "glob@10": "npm:not-glob@1.0.0"
  npm: 11.6.0
`);
  expect(messages).toHaveLength(2);
  expect(messages[0]).toContain("not-ms");
  expect(messages[1]).toContain("not-glob");
});

describe("checkAllowlist", () => {
  const production = collectProductionDependencies(manifests);

  test("passes when every production dependency is listed with a reason", () => {
    expect(checkAllowlist(production, allowlist)).toEqual([]);
  });

  test("fails on a production dependency missing from the list", () => {
    const { sharp: _sharp, ...web } = allowlist.packages["apps/web"];
    const violations = checkAllowlist(production, { packages: { ...allowlist.packages, "apps/web": web } });
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain('apps/web: "sharp" is a production dependency but is not in');
  });

  test("fails on an entry whose dependency is gone", () => {
    const violations = checkAllowlist(production, {
      packages: { ...allowlist.packages, "packages/logger": { pino: "Logs", "pino-pretty": "Pretty logs" } },
    });
    expect(violations).toEqual([
      expect.stringContaining(
        'packages/logger: "pino-pretty" is in production-dependencies.json but is no longer'
      ),
    ]);
  });

  test("reads a dependency named like an object property as unlisted", () => {
    const withConstructor = new Map([["packages/logger", new Set(["pino", "constructor"])]]);
    expect(checkAllowlist(withConstructor, { packages: { "packages/logger": { pino: "Logs" } } })).toEqual([
      expect.stringContaining('packages/logger: "constructor" is a production dependency but is not in'),
    ]);
  });

  test("fails on an entry for a dev dependency", () => {
    const violations = checkAllowlist(production, {
      packages: { ...allowlist.packages, "packages/types": { zod: "Schemas" } },
    });
    expect(violations).toEqual([expect.stringContaining('packages/types: "zod" is in')]);
  });

  test("fails on an empty reason", () => {
    const violations = checkAllowlist(production, {
      packages: { ...allowlist.packages, "packages/logger": { pino: "  " } },
    });
    expect(violations).toEqual([expect.stringContaining('packages/logger: "pino" needs a one-line reason')]);
  });
});

describe("isNewDependencyBoxTicked", () => {
  test("reads the ticked box", () => {
    expect(isNewDependencyBoxTicked(tickedBody)).toBe(true);
  });

  test("reads an unticked box, an absent box and an empty body as not ticked", () => {
    expect(isNewDependencyBoxTicked(tickedBody.replace("[x] This PR adds", "[ ] This PR adds"))).toBe(false);
    expect(isNewDependencyBoxTicked("- [x] This PR contains breaking changes")).toBe(false);
    expect(isNewDependencyBoxTicked(undefined)).toBe(false);
  });

  test("ignores a ticked example inside an HTML comment", () => {
    expect(
      isNewDependencyBoxTicked("## Merge danger\n\n<!--\n- [x] This PR adds a production dependency\n-->")
    ).toBe(false);
  });

  test("accepts an uppercase mark, markdown emphasis and an appended clause", () => {
    expect(
      isNewDependencyBoxTicked("## Merge danger\n\n* [X] **This PR adds a production dependency** (sharp)")
    ).toBe(true);
  });

  test("ignores a ticked box outside the Merge danger section", () => {
    expect(isNewDependencyBoxTicked("## Testing\n\n- [x] This PR adds a production dependency")).toBe(false);
    expect(
      isNewDependencyBoxTicked(
        "## Merge danger\n\n- [ ] This PR contains breaking changes\n\n## Notes\n\n- [x] This PR adds a production dependency"
      )
    ).toBe(false);
  });

  test("reads the first matching box in the section, as label sync does", () => {
    expect(
      isNewDependencyBoxTicked(
        "## Merge danger\n\n- [ ] This PR adds a production dependency\n- [x] This PR adds a production dependency"
      )
    ).toBe(false);
  });
});

describe("stripHtmlComments", () => {
  test("removes comments, including one rebuilt by removing another", () => {
    expect(stripHtmlComments("a<!-- x -->b")).toBe("ab");
    expect(stripHtmlComments("<!<!-- -->-- - [x] hidden -->")).toBe("");
  });
});

describe("checkPullRequest", () => {
  const grown = {
    packages: {
      ...allowlist.packages,
      "packages/logger": { pino: "Logs", "pino-roll": "Rotates log files" },
    },
  };

  test("fails when the list gains an entry without the ticked box", () => {
    const violations = checkPullRequest({ baseAllowlist: allowlist, headAllowlist: grown, body: "" });
    expect(violations[0]).toContain("packages/logger: pino-roll");
  });

  test("passes when the list gains an entry and the box is ticked", () => {
    expect(checkPullRequest({ baseAllowlist: allowlist, headAllowlist: grown, body: tickedBody })).toEqual(
      []
    );
  });

  test("counts an entry moved to another package as added", () => {
    const moved = {
      packages: { "apps/web": allowlist.packages["apps/web"], "packages/cache": { pino: "Structured logs" } },
    };
    expect(checkPullRequest({ baseAllowlist: allowlist, headAllowlist: moved, body: "" })[0]).toContain(
      "packages/cache: pino"
    );
  });

  test("counts an entry named like an object property as added", () => {
    const grownByConstructor = {
      packages: { ...allowlist.packages, "packages/logger": { pino: "Logs", constructor: "Aliased ms" } },
    };
    expect(
      checkPullRequest({ baseAllowlist: allowlist, headAllowlist: grownByConstructor, body: "" })[0]
    ).toContain("packages/logger: constructor");
  });

  test("passes without the box when entries are only removed or reworded", () => {
    const shrunk = { packages: { "apps/web": { next: "Renders the app" } } };
    expect(checkPullRequest({ baseAllowlist: allowlist, headAllowlist: shrunk, body: "" })).toEqual([]);
  });
});

describe("pr-label-sync.yml", () => {
  const workflow = readFileSync(new URL("../.github/workflows/pr-label-sync.yml", import.meta.url), "utf8");

  test("reads the PR body with the same patterns as the check", () => {
    const { checkboxLine, newDependency, emphasis, htmlComment, nextH2 } = PR_BODY_PATTERNS;
    for (const snippet of [
      `const CHECKBOX_LINE = ${checkboxLine};`,
      `checkboxFor(${newDependency})`,
      `text.replace(${emphasis}, "")`,
      `body.replace(${htmlComment}, "")`,
      `after.search(${nextH2})`,
    ]) {
      expect(workflow).toContain(snippet);
    }
  });
});

describe("parseWorkspaceGlobs", () => {
  test("reads the packages list up to the next top-level key", () => {
    const yaml = 'packages:\n  - "apps/*"\n  # tools\n  - packages/* # shared\n\ncatalog:\n  zod: 4.0.0\n';
    expect(parseWorkspaceGlobs(yaml)).toEqual(["apps/*", "packages/*"]);
  });

  test("refuses an exclusion it cannot apply", () => {
    expect(() => parseWorkspaceGlobs('packages:\n  - "packages/*"\n  - "!packages/legacy"\n')).toThrow(
      /excludes "!packages\/legacy"/
    );
  });
});
