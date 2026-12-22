import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

// createRequire also supports CI's isolated NODE_PATH parser installation.
const { load, loadAll } = createRequire(import.meta.url)("js-yaml");
const readYaml = (path) => load(readFileSync(path, "utf8"));

export function composeDefault(value) {
  // Read committed defaults, never the runner's environment or a local .env file.
  const result = value.replace(/\$\{[A-Za-z_][A-Za-z0-9_]*:-([^{}]*)\}/g, "$1");
  if (result.includes("$") || !result || /\s/.test(result)) {
    throw new Error(`Image needs an explicit committed default: ${value}`);
  }
  return result;
}

export function collectImages(node, found = new Set()) {
  if (!node || typeof node !== "object") return found;
  for (const [key, value] of Object.entries(node)) {
    if (key === "image" && typeof value === "string" && value) found.add(composeDefault(value));
    if (value && typeof value === "object") collectImages(value, found);
  }
  // An operator creates this Deployment after Helm has finished rendering.
  if (node.kind === "SpiceDBCluster") found.add(`authzed/spicedb:${node.spec.version}`);
  // Envoy Gateway embeds its configuration (including the rate-limit image) in a ConfigMap string.
  if (node.kind === "ConfigMap") {
    for (const [name, value] of Object.entries(node.data ?? {})) {
      if (/\.ya?ml$/.test(name)) collectImages(load(value), found);
    }
  }
  return found;
}

// Both files ship image defaults; parsing all services includes Compose profiles without starting anything.
function addComposeImages(add) {
  for (const file of ["docker/docker-compose.yml", "docker-compose.dev.yml"]) {
    for (const [name, service] of Object.entries(readYaml(file).services)) {
      if (service.image) add(composeDefault(service.image), `${file}#${name}`);
    }
  }
}

// Published charts carry their release's appVersion, but main's copy goes stale. `latest` is the tag a
// release moves only when it is the latest stable one, so the chart is rendered with that instead.
function renderChart(run, profile) {
  const args = [
    "template",
    "security",
    "charts/formbricks",
    "--set",
    "formbricks.webappUrl=https://security-scan.invalid",
    "--set",
    "deployment.image.tag=latest",
  ];
  if (profile) args.push("--values", profile);
  return loadAll(run("helm", args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }));
}

// The images the Helm chart renders, with its defaults and with every optional profile on.
function addChartImages(run, add) {
  for (const profile of [null, "scripts/container-security/profiles.yaml"]) {
    const found = new Set();
    for (const doc of renderChart(run, profile)) collectImages(doc, found);
    // Helm ignores a value the chart no longer reads, and a committed digest beats the tag: either would
    // bring a stale image back.
    const stale = [...found].find((image) => /^ghcr\.io\/formbricks\/formbricks[:@](?!latest$)/.test(image));
    if (stale) throw new Error(`The chart ignored deployment.image.tag=latest and rendered ${stale}`);
    for (const image of found) add(image, `charts/formbricks#${profile ? "optional" : "default"}`);
  }
}

export function inventory(run = execFileSync) {
  const images = new Map();
  const add = (image, source) => {
    if (!images.has(image)) images.set(image, new Set());
    images.get(image).add(source);
  };
  addComposeImages(add);
  addChartImages(run, add);
  const operators = JSON.parse(readFileSync("scripts/container-security/operator-images.json", "utf8"));
  const gateway = readYaml("charts/formbricks/Chart.yaml").dependencies.find((d) => d.alias === "envoy");
  if (gateway.version !== operators.gatewayChartVersion) {
    throw new Error("Update operator-images.json from the new Envoy Gateway release before scanning");
  }
  add(operators.envoyProxyImage, operators.source);
  return [...images]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([image, sources]) => ({ image, sources: [...sources] }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  writeFileSync(process.argv[2] ?? "image-inventory.json", JSON.stringify(inventory(), null, 2) + "\n");
}
