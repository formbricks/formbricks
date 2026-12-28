import yaml from "js-yaml";
import { execFile, spawn, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { promisify } from "node:util";
import { runInNewContext } from "node:vm";
import { expect, test } from "vitest";
import { fixture, holders, repository } from "./ci-infrastructure-fixtures";

const e2eWorkflow = yaml.load(readFileSync(join(repository, ".github/workflows/e2e.yml"), "utf8")) as {
  jobs: {
    build: {
      "timeout-minutes": number;
      steps: { name?: string; run?: string; uses?: string; "timeout-minutes"?: number }[];
    };
  };
};
const job = e2eWorkflow.jobs.build;
const build = job.steps.find((step) => step.name?.startsWith("Build App"));

test("E2E deadlines accommodate a half-speed run and stop hangs before the merge queue expires", () => {
  // Merge queue run 50897418738 spent 639s building, 358s testing and 141s on everything else.
  const buildMinutes = build?.["timeout-minutes"];
  const suiteMinutes = job.steps.find((step) => step.name === "Run E2E Tests")?.["timeout-minutes"];
  if (!buildMinutes || !suiteMinutes) throw new Error("Missing E2E step timeout");
  expect.soft(buildMinutes * 60).toBeGreaterThan(2 * 639);
  expect.soft(suiteMinutes * 60).toBeGreaterThan(2 * 358);
  expect(job["timeout-minutes"] * 60).toBeGreaterThan((buildMinutes + suiteMinutes) * 60 + 2 * 141);
  expect(job["timeout-minutes"]).toBeLessThan(60);
});

test("E2E setup recovers from an apt timeout before installing the requested browsers", () => {
  const { directory, env, command } = fixture();
  command(
    "pnpm",
    `
printf '%s\\n' "$*" >> "$FIXTURE/commands"
if [[ "$*" == *install-deps* || "$*" == *--with-deps* ]]; then
  if [[ ! -e "$FIXTURE/apt-failed" ]]; then
    touch "$FIXTURE/apt-failed"
    echo 'apt mirror stalled' >&2
    exit 124
  fi
fi`
  );
  if (!build?.run) throw new Error("Missing E2E build step");
  if (job.steps.some((step) => step.uses === "./.github/actions/stage-ci-network")) {
    const stage = yaml.load(
      readFileSync(join(repository, ".github/actions/stage-ci-network/action.yml"), "utf8")
    ) as { runs: { steps: { run: string }[] } };
    const staged = spawnSync("bash", ["-c", stage.runs.steps[0].run], {
      env: { ...env, GITHUB_ACTION_PATH: join(repository, ".github/actions/stage-ci-network") },
      encoding: "utf8",
    });
    // Setup, not the behaviour under test: a staging failure stops the test like a missing step does.
    if (staged.status !== 0) throw new Error(`Staging the CI network helper failed:\n${staged.stderr}`);
  }
  // The step runs the staged helpers, so the working directory need not contain them.
  const result = spawnSync("bash", ["-c", build.run], { cwd: directory, env, encoding: "utf8" });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const commands = readFileSync(join(directory, "commands"), "utf8");
  expect(commands).toContain("playwright install chromium firefox ffmpeg");
});

test("a persistent apt failure stops setup before any browser install", () => {
  const { directory, env, command } = fixture();
  command("pnpm", 'echo "$*" >> "$FIXTURE/commands"; exit 42');
  const result = spawnSync("bash", ["scripts/install-playwright-ci.sh", "chromium"], {
    cwd: repository,
    env,
    encoding: "utf8",
  });
  expect(result.status).toBe(42);
  expect(readFileSync(join(directory, "commands"), "utf8").trim().split("\n")).toEqual([
    "exec playwright install-deps chromium",
    "exec playwright install-deps chromium",
  ]);
});

test("the apt fallback stops a stray apt-get and waits for the dpkg locks before touching dpkg", () => {
  // Playwright's apt-get runs under sudo, outside the process group `timeout` stops (ENG-7557).
  const { directory, env, command } = fixture();
  // Record what each sudo call does; the dpkg lock wait is recorded by its target, not its source.
  command(
    "sudo",
    `if [[ "$1 \${2-}" == "python3 -c" ]]; then echo "wait for the dpkg locks in \${!#}"; else echo "sudo $*"; fi >> "$FIXTURE/commands"`
  );
  command(
    "pnpm",
    `
echo "$*" >> "$FIXTURE/commands"
if [[ "$*" == *install-deps* && ! -e "$FIXTURE/apt-failed" ]]; then touch "$FIXTURE/apt-failed"; exit 124; fi`
  );
  const result = spawnSync("bash", ["scripts/install-playwright-ci.sh", "chromium"], {
    cwd: repository,
    env,
    encoding: "utf8",
  });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  const commands = readFileSync(join(directory, "commands"), "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("sudo tee") && !line.startsWith("sudo python3 - "));
  expect(commands).toEqual([
    "exec playwright install-deps chromium",
    "sudo pkill -TERM -f -- (^|[ /])apt-get( |$)",
    "wait for the dpkg locks in /var/lib/dpkg",
    "sudo dpkg --configure -a",
    "exec playwright install-deps chromium",
    "exec playwright install chromium",
  ]);
});

test.each([
  ["apt-get update", true],
  ["/usr/bin/apt-get install -y --no-install-recommends libnss3", true],
  ["sh -c apt-get update&& apt-get install -y --no-install-recommends libnss3", true],
  ["sudo -- sh -c apt-get update&& apt-get install -y libnss3", true],
  ["/usr/bin/dpkg --status-fd 35 --configure --pending", false],
  ["sudo pkill -TERM -f -- (^|[ /])apt-get( |$)", false],
  ["node playwright install-deps chromium", false],
])("the stray-apt pattern matches %j: %s", (commandLine, matches) => {
  // pkill -f matches the joined command line with POSIX extended regular expressions, as [[ =~ ]] does.
  const result = spawnSync(
    "bash",
    ["-c", 'source scripts/ci-network.sh; [[ "$1" =~ $CI_APT_PROCESS_PATTERN ]]', "bash", commandLine],
    { cwd: repository }
  );
  expect(result.status).toBe(matches ? 0 : 1);
});

// A fixture for ci_wait_for_dpkg_lock: sudo runs the command as the test user, against lock files in a
// temporary dpkg directory.
const lockWaitFixture = () => {
  const { directory, env, command } = fixture();
  command("sudo", 'exec "$@"');
  // A bounded run like GNU timeout's, for runners (and macOS) without one. The watchdog takes its
  // sleep down with it, so nothing outlives the test.
  command(
    "timeout",
    `while [[ "$1" == --* ]]; do shift; done; limit="\${1%s}"; shift
"$@" & pid=$!
( trap 'kill "$nap" 2>/dev/null; exit 0' TERM; /bin/sleep "$limit" & nap=$!; wait "$nap"; kill "$pid" 2>/dev/null ) &
watchdog=$!
status=0; wait "$pid" || status=$?
kill "$watchdog" 2>/dev/null || true
exit "$status"`
  );
  const dpkg = join(directory, "dpkg");
  mkdirSync(dpkg);
  for (const name of ["lock-frontend", "lock"]) writeFileSync(join(dpkg, name), "");
  return { env, dpkg };
};

// Hold one lock as apt or dpkg does (fcntl) for the given seconds, or until release() when none are
// given, and resolve once it is held.
const holdLock = async (path: string, seconds?: number) => {
  const holder = spawn(
    "python3",
    [
      "-c",
      "import fcntl, sys, time; f = open(sys.argv[1], 'a'); fcntl.lockf(f, fcntl.LOCK_EX); print('held', flush=True); time.sleep(float(sys.argv[2])) if sys.argv[2] else sys.stdin.read()",
      path,
      seconds === undefined ? "" : String(seconds),
    ],
    { stdio: ["pipe", "pipe", "inherit"] }
  );
  holders.push(holder);
  await new Promise<void>((resolve) => holder.stdout.once("data", () => resolve()));
  return { release: () => holder.stdin.end() };
};

// Whether another process could take this lock now, as a new apt-get would try first.
const lockIsFree = (path: string) =>
  spawnSync("python3", [
    "-c",
    "import fcntl, sys; fcntl.lockf(open(sys.argv[1], 'a'), fcntl.LOCK_EX | fcntl.LOCK_NB)",
    path,
  ]).status === 0;

const waitForLocks = (dpkg: string, seconds = 3) => [
  "-c",
  'source scripts/ci-network.sh; ci_wait_for_dpkg_lock "$1" "$2"',
  "test",
  String(seconds),
  dpkg,
];

test.each([
  ["waits for apt's lock-frontend to be released", "lock-frontend"],
  ["waits for the lock a dpkg left running by a stopped apt-get still holds", "lock"],
])(
  "ci_wait_for_dpkg_lock %s",
  async (_name, lockName) => {
    const { env, dpkg } = lockWaitFixture();
    await holdLock(join(dpkg, lockName), 1);
    const started = Date.now();
    const result = spawnSync("bash", waitForLocks(dpkg), { cwd: repository, env, encoding: "utf8" });
    expect(result.status, result.stderr).toBe(0);
    expect(Date.now() - started).toBeGreaterThanOrEqual(500);
  },
  15_000
);

test("ci_wait_for_dpkg_lock fails when a dpkg lock is still held at the deadline", async () => {
  const { env, dpkg } = lockWaitFixture();
  await holdLock(join(dpkg, "lock"), 30);
  const result = spawnSync("bash", waitForLocks(dpkg), { cwd: repository, env, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(1);
  expect(result.stderr).toContain("were still held after 3s");
}, 15_000);

test("ci_wait_for_dpkg_lock keeps lock-frontend while it waits for lock, so no apt-get slips in between", async () => {
  const { env, dpkg } = lockWaitFixture();
  const lock = await holdLock(join(dpkg, "lock"));
  // The deadline is not under test here; leave room for a loaded runner to start the helper.
  const waiting = spawn("bash", waitForLocks(dpkg, 20), { cwd: repository, env, stdio: "ignore" });
  holders.push(waiting);
  const exited = new Promise<number | null>((resolve) => waiting.once("exit", resolve));
  // lock stays held until released below, so the wait is still running whenever lock-frontend is taken.
  const deadline = Date.now() + 15_000;
  while (lockIsFree(join(dpkg, "lock-frontend")) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  expect(lockIsFree(join(dpkg, "lock-frontend"))).toBe(false);
  lock.release();
  expect(await exited).toBe(0);
}, 30_000);

test.each([
  "http://archive.ubuntu.com/ubuntu",
  "http://azure.archive.ubuntu.com/ubuntu",
  "mirror+file:/etc/apt/apt-mirrors.txt",
  "mirror+file:/etc/apt/blacksmith-ubuntu-mirrors.txt",
])(
  "apt fallback switches to an independent Ubuntu mirror for %s and preserves third-party sources",
  (source) => {
    const { directory, env, command } = fixture();
    command("sudo", 'exec "$@"');
    const apt = join(directory, "apt");
    mkdirSync(join(apt, "apt.conf.d"), { recursive: true });
    mkdirSync(join(apt, "sources.list.d"));
    const legacyUri =
      source === "http://archive.ubuntu.com/ubuntu"
        ? "http://us-east-2.ec2.archive.ubuntu.com/ubuntu"
        : source;
    const uris = source.startsWith("mirror+file:")
      ? `${source} ${source}`
      : `${source} http://security.ubuntu.com/ubuntu`;
    writeFileSync(join(apt, "sources.list"), `deb ${legacyUri} noble main\n`);
    const sources = join(apt, "sources.list.d/ubuntu.sources");
    writeFileSync(
      sources,
      `URIs: ${uris}\nSuites: noble noble-security\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n`
    );
    const thirdParty = join(apt, "sources.list.d/docker.list");
    const thirdPartyContents =
      "deb https://download.docker.com/linux/ubuntu noble stable\ndeb mirror+file:/etc/apt/vendor-mirrors.txt noble stable\n";
    writeFileSync(thirdParty, thirdPartyContents);
    const result = spawnSync(
      "bash",
      [
        "-c",
        'source scripts/ci-network.sh; ci_configure_apt "$1"; ci_use_fallback_apt_mirror "$1"',
        "test",
        apt,
      ],
      { cwd: repository, env, encoding: "utf8" }
    );
    expect(result.status, result.stderr).toBe(0);
    const fallback = "https://mirrors.edge.kernel.org/ubuntu";
    expect(readFileSync(join(apt, "sources.list"), "utf8")).toContain(`${fallback} noble main`);
    expect(readFileSync(sources, "utf8")).toBe(
      `URIs: ${fallback} ${fallback}\nSuites: noble noble-security\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n`
    );
    expect(readFileSync(thirdParty, "utf8")).toBe(thirdPartyContents);
    expect(readFileSync(join(apt, "apt.conf.d/99formbricks-ci"), "utf8")).toContain(
      'APT::Update::Error-Mode "any";'
    );
    expect(result.stdout).not.toContain("::warning::No Ubuntu apt source matched");
    expect(readFileSync(join(apt, "apt.conf.d/99formbricks-ci"), "utf8")).toContain(
      'DPkg::Lock::Timeout "30";'
    );
  }
);

// The arm64 release image smoke jobs run this too; Azure's archive mirror has no arm64 packages.
test("apt fallback on arm64 switches ports sources to the Azure ports mirror", () => {
  const { directory, env, command } = fixture();
  command("sudo", 'exec "$@"');
  command("dpkg", "echo arm64");
  const apt = join(directory, "apt");
  mkdirSync(join(apt, "sources.list.d"), { recursive: true });
  // Blacksmith's and GitHub's (ubuntu-24.04-arm) runner mirror lists, as legacy .list lines.
  writeFileSync(
    join(apt, "sources.list"),
    "deb mirror+file:/etc/apt/blacksmith-ubuntu-mirrors.txt noble main\ndeb mirror+file:/etc/apt/apt-mirrors.txt noble main\n"
  );
  const sources = join(apt, "sources.list.d/ubuntu.sources");
  writeFileSync(sources, "URIs: http://ports.ubuntu.com/ubuntu-ports/\nSuites: noble noble-security\n");
  const thirdParty = join(apt, "sources.list.d/docker.list");
  writeFileSync(thirdParty, "deb https://download.docker.com/linux/ubuntu noble stable\n");
  const result = spawnSync(
    "bash",
    ["-c", 'source scripts/ci-network.sh; ci_use_fallback_apt_mirror "$1"', "test", apt],
    { cwd: repository, env, encoding: "utf8" }
  );
  expect(result.status, result.stderr).toBe(0);
  expect(readFileSync(join(apt, "sources.list"), "utf8")).toBe(
    "deb https://azure.ports.ubuntu.com/ubuntu-ports noble main\ndeb https://azure.ports.ubuntu.com/ubuntu-ports noble main\n"
  );
  expect(readFileSync(sources, "utf8")).toBe(
    "URIs: https://azure.ports.ubuntu.com/ubuntu-ports/\nSuites: noble noble-security\n"
  );
  expect(readFileSync(thirdParty, "utf8")).toBe(
    "deb https://download.docker.com/linux/ubuntu noble stable\n"
  );
  expect(result.stdout).not.toContain("::warning::");
});

test("a fallback that matches no Ubuntu source says so instead of retrying silently", () => {
  const { directory, env, command } = fixture();
  command("sudo", 'exec "$@"');
  const apt = join(directory, "apt");
  mkdirSync(join(apt, "sources.list.d"), { recursive: true });
  writeFileSync(join(apt, "sources.list.d/vendor.sources"), "URIs: mirror+file:/etc/apt/other-mirrors.txt\n");
  const result = spawnSync(
    "bash",
    ["-c", 'source scripts/ci-network.sh; ci_use_fallback_apt_mirror "$1"', "test", apt],
    {
      cwd: repository,
      env,
      encoding: "utf8",
    }
  );
  expect(result.status, result.stderr).toBe(0);
  expect(result.stdout).toContain("::warning::No Ubuntu apt source matched the fallback-mirror rewrite");
});

test("a kind download failure skips cluster diagnostics without an isolated kubeconfig", () => {
  const { directory, env, command } = fixture();
  writeFileSync(join(directory, "commands"), "");
  command("curl", "exit 22");
  command("helm", 'echo helm >> "$FIXTURE/commands"; exit 1');
  command("kubectl", 'echo kubectl >> "$FIXTURE/commands"; exit 1');
  const result = spawnSync("bash", ["charts/formbricks/tests/envoy-kind-integration.sh"], {
    cwd: repository,
    env,
    encoding: "utf8",
  });
  expect(result.status).toBe(22);
  expect(result.stderr).toContain("No isolated kind kubeconfig is available");
  expect(readFileSync(join(directory, "commands"), "utf8")).toBe("");
});

test("artifact downloads recover from an HTTP 500", async () => {
  let requests = 0;
  const server = createServer((_request, response) => {
    response.writeHead(++requests === 1 ? 500 : 200);
    response.end(requests === 1 ? "unavailable" : "artifact");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server port");
    const result = await promisify(execFile)(
      "bash",
      ["-c", 'source scripts/ci-network.sh; ci_download "$1"', "test", `http://127.0.0.1:${address.port}`],
      { cwd: repository }
    );
    expect(result.stdout).toBe("artifact");
    expect(requests).toBe(2);
  } finally {
    server.close();
  }
}, 15_000);

test("a push to main keeps its integration tests when the next one lands, and other runs are superseded", () => {
  const { concurrency } = yaml.load(
    readFileSync(join(repository, ".github/workflows/integration-tests.yml"), "utf8")
  ) as { concurrency: { group: string; "cancel-in-progress": boolean } };
  // The operators these expressions use mean the same in JavaScript. In a called workflow, `github` is the caller's.
  const group = (workflow: string, event_name: string, ref: string, run_id: number, number?: number) =>
    concurrency.group.replace(/\$\{\{(.+?)\}\}/g, (_match, expression: string) =>
      String(
        runInNewContext(expression, {
          github: { workflow, event_name, ref, run_id, event: { pull_request: { number } } },
        })
      )
    );
  const main = "refs/heads/main";

  expect(group("SonarQube", "push", main, 1)).not.toBe(group("SonarQube", "push", main, 2));

  expect(concurrency["cancel-in-progress"]).toBe(true);
  const queued = "refs/heads/gh-readonly-queue/main/pr-7-abc";
  for (const [workflow, event, ref, number] of [
    ["PR Update", "pull_request", "refs/pull/7/merge", 7],
    ["PR Update", "merge_group", queued, undefined],
    ["Integration Tests", "workflow_dispatch", main, undefined],
    ["SonarQube", "workflow_dispatch", main, undefined],
  ] as const) {
    expect(group(workflow, event, ref, 1, number), event).toBe(group(workflow, event, ref, 2, number));
  }
});

// apps/web/scripts/skip-build-typecheck.mjs skips the build's typecheck when CI_SKIP_BUILD_TYPECHECK=1. That
// is sound only where the same run typechecks in a required job of its own, which is pr.yml.
test("only the PR gate's app builds skip the build's typecheck, and the gate requires the Typecheck job", () => {
  const tracked = spawnSync(
    "git",
    ["grep", "-l", "CI_SKIP_BUILD_TYPECHECK", "--", ".github", "docker", "apps/web/Dockerfile"],
    {
      cwd: repository,
      encoding: "utf8",
    }
  );
  const skipping = tracked.stdout.split("\n").filter(Boolean).sort();
  expect(skipping).toEqual([".github/workflows/api-v3-contract-tests.yml", ".github/workflows/e2e.yml"]);

  const gate = yaml.load(readFileSync(join(repository, ".github/workflows/pr.yml"), "utf8")) as {
    jobs: Record<string, { uses?: string; needs?: string[] }>;
  };
  const callers = (workflow: string) =>
    Object.entries(gate.jobs)
      .filter(([, gateJob]) => gateJob.uses === `./.github/workflows/${workflow}`)
      .map(([id]) => id);
  expect(callers("typecheck.yml")).toHaveLength(1);
  expect(gate.jobs.required.needs).toEqual(expect.arrayContaining(callers("typecheck.yml")));
  for (const path of skipping) {
    const name = path.replace(".github/workflows/", "");
    expect(callers(name), name).toHaveLength(1);
    // No other workflow may call one: its run would have no Typecheck job beside the build.
    const others = spawnSync("git", ["grep", "-l", `uses: ./.github/workflows/${name}`, "--", ".github"], {
      cwd: repository,
      encoding: "utf8",
    });
    expect(others.stdout.split("\n").filter(Boolean)).toEqual([".github/workflows/pr.yml"]);
    // A run started by hand has no gate around it, so there the build keeps its own check.
    expect(readFileSync(join(repository, path), "utf8")).toContain(
      "CI_SKIP_BUILD_TYPECHECK: ${{ github.event_name != 'workflow_dispatch' && '1' || '' }}"
    );
  }
});
