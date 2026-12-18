// Shows what a page offers a scene: saves a screenshot and prints every button, link, tab, menu item and
// field with its accessible name, plus where widgets mount (iframes, shadow roots). Signed in when the
// current folder has auth.json. Usage, from the video's working folder:
//   node <skill>/scripts/probe.mjs URL [screenshot.png] [--click "Button name"]…
// Each --click presses the button, tab or menu item of that name first, to probe a dialog, a tab or a menu.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { loadPlaywright } from "./record.mjs";

const args = process.argv.slice(2);
const clicks = [];
for (let i; (i = args.indexOf("--click")) !== -1; ) clicks.push(...args.splice(i, 2).slice(1));
const [url, shot = "probe.png"] = args;
if (!url) {
  console.error('usage: probe.mjs URL [screenshot.png] [--click "Button name"]…');
  process.exit(1);
}

const { chromium } = loadPlaywright();
const browser = await chromium.launch({ channel: "chrome" });
const auth = join(process.cwd(), "auth.json");
const context = await browser.newContext({
  viewport: { width: 1440, height: 900 },
  storageState: existsSync(auth) ? auth : undefined,
});
const page = await context.newPage();
await page.goto(url, { waitUntil: "load" });
await page.waitForLoadState("networkidle").catch(() => {});
await page.waitForTimeout(2000);
for (const name of clicks) {
  await page.getByRole("button", { name }).or(page.getByRole("tab", { name })).or(page.getByRole("menuitem", { name })).first().click();
  await page.waitForTimeout(800);
}
await page.screenshot({ path: shot });

const report = await page.evaluate(() => {
  const roots = [document];
  const hosts = [];
  for (const el of document.querySelectorAll("*")) {
    if (el.shadowRoot) {
      roots.push(el.shadowRoot);
      hosts.push(`${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""} > ${[...el.shadowRoot.children].map((c) => c.tagName.toLowerCase() + (c.className ? "." + String(c.className).split(" ")[0] : "")).join(", ")}`);
    }
  }
  const selector = "button, a[href], input, textarea, select, [role=tab], [role=menuitem], [role=radio], [role=switch], [role=option]";
  const lines = [];
  for (const root of roots) {
    for (const el of root.querySelectorAll(selector)) {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      const role = el.getAttribute("role") ?? el.tagName.toLowerCase();
      const name = el.getAttribute("aria-label") ?? el.getAttribute("placeholder") ?? (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 60);
      lines.push(`${role.padEnd(9)} ${name || "(no name)"}  @${Math.round(r.x)},${Math.round(r.y)}`);
    }
  }
  return { lines, hosts, iframes: [...document.querySelectorAll("iframe")].map((f) => f.src || "(inline)") };
});
console.log(report.lines.join("\n"));
console.log(`\nshadow roots: ${report.hosts.length ? "\n  " + report.hosts.join("\n  ") : "none"}`);
console.log(`iframes: ${report.iframes.length ? report.iframes.join(", ") : "none"}`);
console.log(`screenshot: ${shot}`);
await browser.close();
