import yaml from "js-yaml";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "vitest";

// No pull request check runs Dependabot's jobs, so a gap between dependabot.yml and the files it covers only
// shows up later, as a red job outside any PR (ENG-8378).

const root = fileURLToPath(new URL("..", import.meta.url));
const readYaml = (file: string) => yaml.load(readFileSync(path.join(root, file), "utf8"));

interface UpdateEntry {
  "package-ecosystem": string;
  directory?: string;
  directories?: string[];
  registries?: string[];
  "exclude-paths"?: string[];
}

const config = readYaml(".github/dependabot.yml") as {
  registries?: Record<string, { type: string; url: string; username?: string; password?: string }>;
  updates: UpdateEntry[];
};

test("the Helm job may reach every https:// chart repository", () => {
  const helm = config.updates.find((entry) => entry["package-ecosystem"] === "helm");
  const allowed = (helm?.registries ?? []).map((name) => config.registries?.[name]?.url);
  const repositories = (helm?.directories ?? [])
    .flatMap((directory) => {
      const chart = readYaml(path.join(directory, "Chart.yaml")) as {
        dependencies?: { repository?: string }[];
      };
      return chart.dependencies ?? [];
    })
    .flatMap(({ repository }) => (repository?.startsWith("https://") ? [repository] : []));

  expect(repositories).not.toEqual([]);
  expect(allowed).toEqual(expect.arrayContaining(repositories));
});

// GitHub rejects the whole file over one helm-registry without them, which stops every Dependabot job.
test("every Helm registry has a username and a password", () => {
  const helmRegistries = Object.values(config.registries ?? {}).filter(
    ({ type }) => type === "helm-registry"
  );

  expect(helmRegistries).not.toEqual([]);
  for (const registry of helmRegistries) {
    expect(registry).toMatchObject({
      username: expect.stringMatching(/./),
      password: expect.stringMatching(/./),
    });
  }
});

test("the Cube npm job leaves out the root pnpm workspace", () => {
  const directory = "/docker/cube-image";
  const cube = config.updates.find(
    (entry) => entry["package-ecosystem"] === "npm" && entry.directory === directory
  );
  const excluded = (cube?.["exclude-paths"] ?? [])
    .map((file) => path.join(directory, file))
    .filter((file) => existsSync(path.join(root, file)));

  expect(excluded).toEqual(expect.arrayContaining(["/pnpm-lock.yaml", "/pnpm-workspace.yaml"]));
});
