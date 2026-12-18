// The stage of a demo video: the 1920×1080 page the recorder photographs, its look, and the script that
// keeps self-appearing elements of a framed page invisible until a scene reveals them.

/** The video's format. The recorder writes it to frames/stage.env, which assemble.sh reads. */
export const STAGE = { width: 1920, height: 1080, fps: 30, background: "#faf9f5" };

/** Where the framed page sits on the stage: a box under the caption band. */
export const PAGE_BOX = { x: 256, y: 168, width: 1408, height: 880 };

const STAGE_CSS = `
  * { box-sizing: border-box; margin: 0; }
  html, body { width: ${STAGE.width}px; height: ${STAGE.height}px; overflow: hidden; }
  body { background: ${STAGE.background}; color: #0f172a; font-family: -apple-system, BlinkMacSystemFont, "Inter", sans-serif; position: relative; }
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
  #pagebox { position: absolute; left: ${PAGE_BOX.x}px; top: ${PAGE_BOX.y}px; width: ${PAGE_BOX.width}px; height: ${PAGE_BOX.height}px;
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

export const stageHtml = (css) => `<!doctype html><html><head><meta charset="utf-8"><style>${STAGE_CSS}${css}</style></head>
  <body><div id="stage"></div><div id="fx"></div><div id="ripple"></div>${CURSOR_SVG}<div class="bar"></div></body></html>`;

// Hidden in every framed page: the Next.js dev badge and the text caret (it would blink between frames).
export const PAGE_CSS = `nextjs-portal { display: none !important; } * { caret-color: transparent !important; }`;

// Runs in every frame before its own scripts. It keeps the elements matching `selectors` invisible from the
// moment they mount (as light DOM, or inside the shadow root of a child of <body>, where website SDKs put
// their widgets) until the scene calls revealHeld. An entrance that real time decides (a delay, a fetch)
// then lands on the voiceover instead.
export const holdUntilRevealed = (selectors) => {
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
