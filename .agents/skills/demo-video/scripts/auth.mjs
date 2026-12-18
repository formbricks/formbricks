// Signs the recorder's browser in to the local app as the seed admin and saves the session to auth.json in
// the current folder. The credentials are read from the repo's seed constants and never printed.
// Usage, from the video's working folder: node <skill>/scripts/auth.mjs
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { APP, loadPlaywright } from "./record.mjs";

const REPO = new URL("../../../../", import.meta.url).pathname;
const seed = readFileSync(join(REPO, "packages/database/src/seed/constants.ts"), "utf8");
const [, email, password] = seed.match(/ADMIN:\s*\{\s*email:\s*"([^"]+)",\s*password:\s*"([^"]+)"/);

const { chromium } = loadPlaywright();
const browser = await chromium.launch({ channel: "chrome" });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await context.newPage();
await page.goto(`${APP}/auth/login`, { waitUntil: "networkidle" });
if (!(await page.locator('input[type="password"]').isVisible().catch(() => false))) {
  const withEmail = page.getByRole("button", { name: /email/i }).first();
  if (await withEmail.isVisible().catch(() => false)) await withEmail.click();
}
await page.locator('input[type="email"], input[name="email"]').first().fill(email);
await page.locator('input[type="password"]').first().fill(password);
await page.keyboard.press("Enter");
try {
  await page.waitForURL((u) => !u.pathname.startsWith("/auth"), { timeout: 30000 });
  await context.storageState({ path: join(process.cwd(), "auth.json") });
  console.log("signed in:", new URL(page.url()).pathname);
} catch {
  await page.screenshot({ path: join(process.cwd(), "auth-failed.png") });
  console.error("sign-in did not finish; see auth-failed.png");
  process.exitCode = 1;
}
await browser.close();
