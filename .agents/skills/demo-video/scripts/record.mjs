// Frame recorder for demo videos. It renders a 1920×1080 stage in headless Chrome (2× for sharp text): a
// caption band, and under it a real page (the local app, signed in, or any local site) in an iframe. It
// takes a JPEG only when something changes and writes an ffmpeg concat list with each frame's duration, so
// video time is scripted, not real time: a slow page costs recording time, never video time.
//
// A video's scenes file imports this module, defines one function per scene and calls run(). RECORDER.md
// documents the API. Run the scenes file from the video's working folder, inside the repo checkout.
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const REPO = new URL("../../../../", import.meta.url).pathname;

export function loadPlaywright() {
  for (const base of [process.cwd(), join(REPO, "apps/web")]) {
    try {
      return createRequire(join(base, "noop.js"))("playwright");
    } catch {
      /* try the next place */
    }
  }
  throw new Error("playwright not found: run from inside a checkout that has node_modules installed");
}

export const FPS = 30;
export const APP = process.env.DEMO_VIDEO_APP_URL ?? "http://localhost:3000";
const ease = (p) => (p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2);

// Where the framed page sits on the stage: a 1408×880 box under the caption band. loadPage sets w, h and s.
export const BOX = { x: 256, y: 168, W: 1408, H: 880, w: 1440, h: 900, s: 1408 / 1440 };

/** A rectangle given in the framed page's own layout pixels, as a rectangle on the stage. */
export const rect = (x, y, w, h, pad = 0) => ({
  x: BOX.x + x * BOX.s - pad,
  y: BOX.y + y * BOX.s - pad,
  w: w * BOX.s + 2 * pad,
  h: h * BOX.s + 2 * pad,
});

// The stage is served from the app's own origin, so the app allows being framed (its X-Frame-Options is
// SAMEORIGIN) and its session cookie reaches the frame.
const STAGE_URL = `${APP}/__demo-video-stage`;

const STAGE_CSS = `
  * { box-sizing: border-box; margin: 0; }
  html, body { width: 1920px; height: 1080px; overflow: hidden; }
  body { background: #faf9f5; color: #0f172a; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; position: relative; }
  .bar { position: absolute; left: 0; right: 0; bottom: 0; height: 10px; background: #00c4b8; z-index: 5; }
  .frame { position: absolute; inset: 0; padding: 96px 120px; display: flex; flex-direction: column; }
  .center { justify-content: center; }
  .kicker { font-size: 26px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: #038178; }
  h1 { font-size: 76px; line-height: 1.1; font-weight: 700; letter-spacing: -.02em; margin-top: 20px; max-width: 1500px; }
  h2 { font-size: 52px; line-height: 1.2; font-weight: 650; letter-spacing: -.01em; margin-top: 18px; max-width: 1640px; }
  .sub { font-size: 34px; line-height: 1.45; color: #475569; margin-top: 28px; max-width: 1400px; }
  .rv { opacity: 0; }
  #band { position: absolute; left: 256px; right: 256px; top: 40px; height: 112px; display: flex; flex-direction: column; justify-content: center; }
  #band .kicker { font-size: 22px; }
  #caption { position: relative; height: 56px; margin-top: 8px; }
  #caption div { position: absolute; left: 0; top: 0; font-size: 38px; font-weight: 650; letter-spacing: -.01em; white-space: nowrap; }
  #pagebox { position: absolute; left: ${BOX.x}px; top: ${BOX.y}px; width: ${BOX.W}px; height: ${BOX.H}px;
    border-radius: 16px; overflow: hidden; box-shadow: 0 24px 70px rgba(15,23,42,.20); background: #fff; }
  #page { border: 0; transform-origin: 0 0; }
  #fx { position: absolute; inset: 0; pointer-events: none; z-index: 20; }
  .hl { position: absolute; border: 4px solid #00c4b8; border-radius: 14px; box-shadow: 0 0 24px rgba(0,196,184,.45); opacity: 0; }
  .pill { position: absolute; padding: 12px 22px; border-radius: 999px; background: #0f172a; color: #fff; font-size: 26px; font-weight: 600;
    white-space: nowrap; opacity: 0; box-shadow: 0 10px 30px rgba(15,23,42,.25); }
  .pill.teal { background: #038178; }
  #cursor { position: absolute; left: 0; top: 0; width: 34px; height: 34px; z-index: 30; opacity: 0; pointer-events: none;
    filter: drop-shadow(0 3px 4px rgba(0,0,0,.3)); }
  #ripple { position: absolute; width: 56px; height: 56px; margin: -28px 0 0 -28px; border-radius: 50%; background: rgba(0,196,184,.45);
    z-index: 29; opacity: 0; pointer-events: none; }
`;

const CURSOR_SVG = `<svg id="cursor" viewBox="0 0 24 24"><path d="M4 2 L4 19 L8.6 14.8 L11.6 21.6 L14.6 20.3 L11.6 13.6 L18 13.6 Z" fill="#0f172a" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>`;

const stageHtml = (css) => `<!doctype html><html><head><meta charset="utf-8"><style>${STAGE_CSS}${css}</style></head>
  <body><div id="stage"></div><div id="fx"></div><div id="ripple"></div>${CURSOR_SVG}<div class="bar"></div></body></html>`;

// Hidden in every framed page: the Next.js dev badge and the text caret (it would blink between frames).
const PAGE_CSS = `nextjs-portal { display: none !important; } * { caret-color: transparent !important; }`;

// Runs in every frame before its own scripts. It keeps the elements matching `selectors` invisible from the
// moment they mount (as light DOM, or inside the shadow root of a child of <body>, where website SDKs put
// their widgets) until the scene calls revealHeld. An entrance that real time decides (a delay, a fetch)
// then lands on the voiceover instead.
const HOLD = (selectors) => {
  if (!selectors.length || window.top === window) return;
  window.__hold = true;
  window.__heldOpacity = 1;
  const held = () => {
    const out = [];
    for (const sel of selectors) {
      out.push(...document.querySelectorAll(sel));
      for (const host of document.body?.children ?? []) if (host.shadowRoot?.querySelector(sel)) out.push(host);
    }
    return out;
  };
  window.__heldCount = () => held().length;
  const tick = () => {
    for (const el of held()) {
      el.style.opacity = window.__hold ? "0" : String(window.__heldOpacity);
      el.style.pointerEvents = window.__hold ? "none" : "";
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

export class Rec {
  constructor(page, dir, pageCss) {
    this.page = page;
    this.dir = dir;
    this.pageCss = pageCss;
    this.frames = [];
    this.t = 0;
    this.n = 0;
    this.cursor = { x: 1700, y: 1000 };
    this.ids = 0;
  }

  // ---- time ----
  async snap() {
    const file = join(this.dir, `f${String(this.n++).padStart(5, "0")}.jpg`);
    await this.page.screenshot({ path: file, type: "jpeg", quality: 90 });
    this.frames.push({ file, d: 0 });
  }
  hold(s) {
    if (!this.frames.length) throw new Error("hold before first snap");
    this.frames.at(-1).d += s;
    this.t += s;
  }
  async at(T, label = "") {
    if (T > this.t + 1e-6) this.hold(T - this.t);
    else if (this.t - T > 0.25) console.warn(`  late by ${(this.t - T).toFixed(2)}s for ${T.toFixed(2)} ${label}`);
  }
  async tween(dur, fn) {
    const n = Math.max(1, Math.round(dur * FPS));
    for (let i = 1; i <= n; i++) {
      await fn(ease(i / n), i / n);
      await this.snap();
      this.hold(1 / FPS);
    }
  }
  async step(fn) {
    await fn();
    await this.snap();
    this.hold(1 / FPS);
  }
  async settle(ms = 500, shown = 0.2) {
    await this.page.waitForTimeout(ms);
    await this.snap();
    this.hold(shown);
  }
  write(total) {
    if (total > this.t) this.hold(total - this.t);
    const lines = this.frames.flatMap((f) => [`file '${f.file}'`, `duration ${f.d.toFixed(4)}`]);
    lines.push(`file '${this.frames.at(-1).file}'`);
    writeFileSync(join(this.dir, "list.txt"), lines.join("\n") + "\n");
    return this.t;
  }

  // ---- stage ----
  ev(fn, arg) {
    return this.page.evaluate(fn, arg);
  }
  async setStage(html) {
    await this.ev((h) => (document.getElementById("stage").innerHTML = h), html);
  }
  async reveal(sel, dur = 0.7, rise = 18) {
    await this.tween(dur, (p) =>
      this.ev(
        ([s, p, r]) => document.querySelectorAll(s).forEach((e) => {
          e.style.opacity = p;
          e.style.transform = `translateY(${(1 - p) * r}px)`;
        }),
        [sel, p, rise]
      )
    );
  }
  async fade(sel, to, dur = 0.5) {
    const from = await this.ev((s) => +getComputedStyle(document.querySelector(s)).opacity, sel);
    await this.tween(dur, (p) =>
      this.ev(([s, v]) => document.querySelectorAll(s).forEach((e) => (e.style.opacity = v)), [sel, from + (to - from) * p])
    );
  }

  // ---- the framed page ----
  async loadPage(url, { width = 1440, kicker = "", wait = 1500 } = {}) {
    BOX.w = width;
    BOX.s = BOX.W / width;
    BOX.h = Math.round(BOX.H / BOX.s);
    await this.ev(([b]) => {
      document.getElementById("stage").innerHTML =
        `<div id="band"><div class="kicker" id="kick"></div><div id="caption"></div></div><div id="pagebox"><iframe id="page"></iframe></div>`;
      Object.assign(document.getElementById("page").style, { width: b.w + "px", height: b.h + "px", transform: `scale(${b.s})` });
    }, [BOX]);
    if (kicker) await this.kicker(kicker);
    this.frame = await (await this.page.waitForSelector("#page")).contentFrame();
    await this.nav(url, wait);
  }
  async nav(url, wait = 1500) {
    await this.frame.goto(url, { waitUntil: "load" });
    await this.frame.waitForLoadState("networkidle").catch(() => {});
    await this.frame.addStyleTag({ content: this.pageCss });
    await this.page.waitForTimeout(wait);
  }
  /** Fades the page box out, navigates, and fades it back in: a cut between two pages within a scene. */
  async cutTo(url, wait = 1500) {
    await this.tween(0.3, (p) => this.ev((p) => (document.getElementById("pagebox").style.opacity = 1 - p), p));
    await this.nav(url, wait);
    await this.tween(0.3, (p) => this.ev((p) => (document.getElementById("pagebox").style.opacity = p), p));
  }
  async box(locator, pad = 0) {
    const r = await locator.first().boundingBox();
    if (!r) throw new Error("no box for " + locator);
    return { x: r.x - pad, y: r.y - pad, w: r.width + 2 * pad, h: r.height + 2 * pad };
  }
  async union(locators, pad = 8) {
    const bs = [];
    for (const l of locators) bs.push(await this.box(l));
    const x = Math.min(...bs.map((b) => b.x)), y = Math.min(...bs.map((b) => b.y));
    const r = Math.max(...bs.map((b) => b.x + b.w)), btm = Math.max(...bs.map((b) => b.y + b.h));
    return { x: x - pad, y: y - pad, w: r - x + 2 * pad, h: btm - y + 2 * pad };
  }
  async revealHeld(dur = 0.5) {
    await this.frame.waitForFunction(() => window.__heldCount?.() > 0, null, { timeout: 20000 });
    await this.page.waitForTimeout(400);
    await this.frame.evaluate(() => { window.__heldOpacity = 0; window.__hold = false; });
    await this.tween(dur, async (p) => {
      await this.frame.evaluate((p) => (window.__heldOpacity = p), p);
      await this.frame.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    });
  }
  async kicker(text) {
    await this.ev((t) => (document.getElementById("kick").textContent = t), text);
  }
  async caption(text, dur = 0.6) {
    const id = `c${this.ids++}`;
    await this.ev(([t, id]) => {
      const d = document.createElement("div");
      d.id = id;
      d.textContent = t;
      d.style.opacity = 0;
      document.getElementById("caption").append(d);
    }, [text, id]);
    await this.tween(dur, (p) =>
      this.ev(([id, p]) => {
        for (const d of document.querySelectorAll("#caption div")) d.style.opacity = d.id === id ? p : Math.min(+d.style.opacity, 1 - p);
      }, [id, p])
    );
    await this.ev((id) => document.querySelectorAll("#caption div").forEach((d) => d.id !== id && d.remove()), id);
  }

  // ---- effects ----
  async hl(b, dur = 0.4) {
    const id = `h${this.ids++}`;
    await this.ev(([b, id]) => {
      const d = document.createElement("div");
      d.className = "hl";
      d.id = id;
      Object.assign(d.style, { left: b.x + "px", top: b.y + "px", width: b.w + "px", height: b.h + "px" });
      document.getElementById("fx").append(d);
    }, [b, id]);
    await this.fade("#" + id, 1, dur);
    return id;
  }
  async pill(text, x, y, cls = "", dur = 0.4) {
    const id = `p${this.ids++}`;
    await this.ev(([t, x, y, id, cls]) => {
      const d = document.createElement("div");
      d.className = "pill " + cls;
      d.id = id;
      d.textContent = t;
      Object.assign(d.style, { left: x + "px", top: y + "px" });
      document.getElementById("fx").append(d);
    }, [text, x, y, id, cls]);
    await this.fade("#" + id, 1, dur);
    return id;
  }
  async setPill(id, text) {
    await this.step(() => this.ev(([id, t]) => (document.getElementById(id).textContent = t), [id, text]));
  }
  async off(...ids) {
    const sel = ids.map((i) => "#" + i).join(",");
    await this.tween(0.35, (p) => this.ev(([s, p]) => document.querySelectorAll(s).forEach((e) => (e.style.opacity = 1 - p)), [sel, p]));
    await this.ev((s) => document.querySelectorAll(s).forEach((e) => e.remove()), sel);
  }

  // ---- cursor ----
  async showCursor(x, y) {
    this.cursor = { x, y };
    await this.ev(([x, y]) => Object.assign(document.getElementById("cursor").style, { left: x + "px", top: y + "px" }), [x, y]);
    await this.fade("#cursor", 1, 0.3);
  }
  async hideCursor() {
    await this.fade("#cursor", 0, 0.3);
  }
  async moveTo(x, y, dur) {
    const a = { ...this.cursor };
    const d = dur ?? Math.min(1.1, Math.max(0.45, Math.hypot(x - a.x, y - a.y) / 1100));
    await this.tween(d, (p) =>
      this.ev(([x, y]) => Object.assign(document.getElementById("cursor").style, { left: x + "px", top: y + "px" }), [a.x + (x - a.x) * p, a.y + (y - a.y) * p])
    );
    this.cursor = { x, y };
  }
  async ripple() {
    const { x, y } = this.cursor;
    await this.tween(0.35, (_, lin) =>
      this.ev(([x, y, p]) => Object.assign(document.getElementById("ripple").style, {
        left: x + "px", top: y + "px", opacity: 1 - p, transform: `scale(${0.3 + p})`,
      }), [x, y, lin])
    );
  }
  async click(locator, { dur, settle = 500, fx = 0.5, fy = 0.5, act } = {}) {
    const b = await this.box(locator);
    await this.moveTo(b.x + b.w * fx, b.y + b.h * fy, dur);
    this.hold(0.15);
    await (act ? act() : locator.first().click());
    await this.ripple();
    await this.settle(settle);
  }
  async type(locator, text, perChar = 0.07) {
    for (let i = 1; i <= text.length; i++) {
      await locator.first().fill(text.slice(0, i));
      await this.snap();
      this.hold(perChar);
    }
  }
}

/**
 * Records the scenes of a video. `scenes` maps a scene number to `async (rec, lineStarts, duration) => {}`.
 * Reads vo/timings.json and writes frames/scene-NN/ in `dir` (default: the current folder). Scene numbers
 * on the command line pick which to record; none means all.
 *
 * Options: `auth` — a Playwright storage-state file for the signed-in app (default: auth.json in `dir`, if
 * there); `hold` — selectors of elements kept invisible until revealHeld (see HOLD above); `pageCss` — CSS
 * added to every framed page; `stageCss` — CSS added to the stage, for a video's own slide layouts.
 */
export async function run(scenes, { dir = process.cwd(), auth, hold = [], pageCss = "", stageCss = "" } = {}) {
  const { chromium } = loadPlaywright();
  const timings = JSON.parse(readFileSync(join(dir, "vo/timings.json"), "utf8"));
  const authFile = auth ?? join(dir, "auth.json");
  const wanted = process.argv.slice(2).map(Number);
  for (const n of wanted.length ? wanted : Object.keys(scenes).map(Number)) {
    const tm = timings[String(n)];
    if (!scenes[n] || !tm) {
      console.error(`scene ${n}: ${scenes[n] ? "no voiceover timings" : "not defined"}`);
      process.exitCode = 1;
      continue;
    }
    const out = join(dir, "frames", `scene-${String(n).padStart(2, "0")}`);
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    const browser = await chromium.launch({ channel: "chrome" });
    const context = await browser.newContext({
      viewport: { width: 1920, height: 1080 },
      deviceScaleFactor: 2,
      storageState: existsSync(authFile) ? authFile : undefined,
    });
    await context.addInitScript(HOLD, hold);
    await context.route(STAGE_URL, (route) => route.fulfill({ contentType: "text/html", body: stageHtml(stageCss) }));
    const page = await context.newPage();
    await page.goto(STAGE_URL);
    const rec = new Rec(page, out, PAGE_CSS + pageCss);
    const t0 = Date.now();
    try {
      await scenes[n](rec, tm.starts, tm.duration);
      const total = rec.write(tm.duration);
      console.log(`scene ${n}: ${rec.n} frames, ${total.toFixed(1)}s (voice ${tm.duration}s) in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
    } catch (e) {
      console.error(`scene ${n} failed:`, e.message.split("\n").slice(0, 6).join("\n"));
      if (rec.frames.length) rec.write(rec.t);
      process.exitCode = 1;
    } finally {
      await browser.close();
    }
  }
}
