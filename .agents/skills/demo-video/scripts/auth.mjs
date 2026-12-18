// Signs the recorder's browser in to the local app as the seed admin and saves the session to auth.json in
// the current folder. The credentials are read from the repo's seed constants and are never printed.
// Usage, from the video's working folder: node <skill>/scripts/auth.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP, REPO, loadPlaywright } from "./record.mjs";

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

// The seed credentials go to a local development host only.
const { hostname } = new URL(APP);
const local = ["localhost", "127.0.0.1", "[::1]"].includes(hostname) || /\.(localhost|test)$/.test(hostname);
if (!local) fail(`refusing to sign in at ${hostname}: the seed admin is for a local development host`);

// auth.json holds a session: it is written only where git ignores it.
try {
  execFileSync("git", ["check-ignore", "-q", join(process.cwd(), "auth.json")]);
} catch {
  fail("refusing to write auth.json here: run from a git-ignored working folder such as .scratch/videos/<slug>/");
}

const seed = readFileSync(join(REPO, "packages/database/src/seed/constants.ts"), "utf8");
const match = seed.match(/ADMIN:\s*\{\s*email:\s*"([^"]+)",\s*password:\s*"([^"]+)"/);
if (!match) fail("the seed admin was not found in packages/database/src/seed/constants.ts");
const [, email, password] = match;

const { chromium } = loadPlaywright();
const browser = await chromium.launch({ channel: "chrome" });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
try {
  await page.goto(`${APP}/auth/login`, { waitUntil: "networkidle" });
  if (!(await page.locator('input[type="password"]').isVisible().catch(() => false))) {
    const withEmail = page.getByRole("button", { name: /email/i }).first();
    if (await withEmail.isVisible().catch(() => false)) await withEmail.click();
  }
  await page.locator('input[type="email"], input[name="email"]').first().fill(email);
  await page.locator('input[type="password"]').first().fill(password);
  await page.keyboard.press("Enter");
  await page.waitForURL((u) => !u.pathname.startsWith("/auth"), { timeout: 30000 });
  await context.storageState({ path: join(process.cwd(), "auth.json") });
  console.log("signed in:", new URL(page.url()).pathname);
} catch {
  // The error is not printed: Playwright's call log can quote what was typed into a field.
  await page.screenshot({ path: join(process.cwd(), "auth-failed.png") }).catch(() => {});
  console.error("sign-in did not finish; see auth-failed.png");
  process.exitCode = 1;
}
await browser.close();
