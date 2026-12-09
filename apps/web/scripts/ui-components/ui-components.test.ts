import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

/**
 * Keeps `docs/agents/ui-components.md` equal to `modules/ui/components`. The map is how a coding agent
 * finds the shared component for a need instead of writing a second one, so a component missing from it is
 * a component that gets rebuilt, and a row naming a deleted one sends the reader nowhere.
 */

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const COMPONENTS_DIR = path.join(WEB_ROOT, "modules/ui/components");
const MAP_FILE = path.resolve(WEB_ROOT, "../../docs/agents/ui-components.md");

const componentDirs = readdirSync(COMPONENTS_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort((a, b) => a.localeCompare(b));

/** The "Use" and "Components" cells of the map's tables: every backticked kebab-case name in them. */
const readMappedDirs = (): string[] => {
  const map = readFileSync(MAP_FILE, "utf8");
  const start = map.indexOf("\n## Map\n");
  const end = map.indexOf("\n## Survey UI\n");
  const names: string[] = [];
  for (const line of map.slice(start, end).split("\n")) {
    if (!line.startsWith("|")) continue;
    const lastCell = line.split("|").at(-2) ?? "";
    for (const match of lastCell.matchAll(/`([a-z][a-z0-9-]*)`/g)) names.push(match[1]);
  }
  return names;
};

describe("docs/agents/ui-components.md", () => {
  const mapped = readMappedDirs();
  // Libraries the map names beside a component (the toast row).
  const mappedDirs = mapped.filter((name) => name !== "react-hot-toast");

  test("finds the map and the components, so the checks below are checking something", () => {
    expect(componentDirs.length).toBeGreaterThan(0);
    expect(mappedDirs.length).toBeGreaterThan(0);
  });

  test("names every directory in modules/ui/components (add a row for a new component)", () => {
    expect(componentDirs.filter((dir) => !mappedDirs.includes(dir))).toEqual([]);
  });

  test("names only directories that exist (drop the row of a removed component)", () => {
    expect(mappedDirs.filter((dir) => !componentDirs.includes(dir))).toEqual([]);
  });

  test("names each directory once, so a need has one answer", () => {
    expect(mappedDirs.filter((dir, index) => mappedDirs.indexOf(dir) !== index)).toEqual([]);
  });
});
