import { type TDrawnCreativeView, render } from "@formbricks/creatives";
import { type TShownCreative, arrangeCreatives, stopArrangingCreatives } from "@/lib/creative-layout";
import { log } from "@/lib/logger";

/**
 * Drawing creatives (ENG-3994), moved from the old JS Core's `lib/creatives/creatives.ts`. SDK Core
 * decides what the page shows (`creatives.show`); the shell draws it with the page's CSP nonce and the
 * appearance the host set, lays it out, and reports presses and dismisses back. A creative already drawn
 * from the same view, nonce and appearance stays put, so its focus and animation are kept.
 */

type TAppearance = "light" | "dark" | "system";

const APPEARANCES: readonly string[] = ["light", "dark", "system"] satisfies TAppearance[];

let views: readonly TDrawnCreativeView[] = [];
let appearance: TAppearance = "light";
/** The visitor's colour scheme, watched once the host asks for `system`. */
let systemScheme: MediaQueryList | null = null;
/** The creatives on the page, by id, with what each was drawn from. */
const shownCreatives = new Map<string, { host: HTMLElement; drawnFrom: string }>();
let handlers: {
  onClick: (id: string) => void;
  onDismiss: (id: string) => void;
  /** After every draw: a change of appearance reaches the Pop-up too. */
  onDraw?: () => void;
} = {
  onClick: () => undefined,
  onDismiss: () => undefined,
};

export const setCreativeHandlers = (next: typeof handlers): void => {
  handlers = next;
};

/** `system` follows the visitor's setting, and a change there redraws. The Pop-up wears it too. */
export const resolveCreativeAppearance = (): "light" | "dark" => {
  if (appearance !== "system") return appearance;
  if (!systemScheme && typeof window.matchMedia === "function") {
    systemScheme = window.matchMedia("(prefers-color-scheme: dark)");
    systemScheme.addEventListener("change", drawCreatives);
  }
  return systemScheme?.matches ? "dark" : "light";
};

const stopWatchingScheme = (): void => {
  systemScheme?.removeEventListener("change", drawCreatives);
  systemScheme = null;
};

function drawCreatives(): void {
  try {
    draw();
    handlers.onDraw?.();
  } catch (error) {
    // A creative that can't be drawn must never break the host page or the SDK.
    log("error", `Could not show creatives: ${String(error)}`);
  }
}

const draw = (): void => {
  if (views.length === 0) {
    for (const { host } of shownCreatives.values()) host.remove();
    shownCreatives.clear();
    stopArrangingCreatives();
    stopWatchingScheme();
    return;
  }

  const nonce = window.__formbricksNonce;
  const drawAppearance = resolveCreativeAppearance();
  const stillShown = new Set<string>();
  const drawn: TShownCreative[] = [];

  for (const view of views) {
    stillShown.add(view.id);
    const drawnFrom = JSON.stringify([view, nonce, drawAppearance]);
    const shown = shownCreatives.get(view.id);
    // A host the page removed (a framework re-rendering <body>) is drawn again.
    if (shown?.drawnFrom === drawnFrom && shown.host.isConnected) {
      drawn.push({ view, host: shown.host });
      continue;
    }

    shown?.host.remove();
    const host = render(view, {
      nonce,
      appearance: drawAppearance,
      onClick: () => handlers.onClick(view.id),
      onDismiss: () => handlers.onDismiss(view.id),
    });
    shownCreatives.set(view.id, { host, drawnFrom });
    drawn.push({ view, host });
  }

  for (const [id, { host }] of shownCreatives) {
    if (stillShown.has(id)) continue;
    host.remove();
    shownCreatives.delete(id);
  }

  arrangeCreatives(drawn);
};

/** `creatives.show`: what the page shows now, newest first. An empty list takes them all off. */
export const showCreatives = (next: readonly TDrawnCreativeView[]): void => {
  views = next;
  drawCreatives();
};

/** `setNonce()`: a style element without the page's nonce stays blocked, so they are drawn again. */
export const redrawCreatives = (): void => {
  drawCreatives();
};

/** `setAppearance()` and setup's `appearance`: creatives follow the survey's (ENG-3998). */
export const setCreativeAppearance = (next: unknown): void => {
  if (typeof next !== "string" || !APPEARANCES.includes(next) || next === appearance) return;
  appearance = next as TAppearance;
  if (appearance !== "system") stopWatchingScheme();
  drawCreatives();
};

/** A batch of Impressions and Clicks; `text/plain` keeps it CORS-simple, `keepalive` lets it outlive the page. */
export const sendCreativeEvents = (url: string, body: string): void => {
  fetch(url, { method: "POST", headers: { "Content-Type": "text/plain" }, body, keepalive: true }).catch(
    () => undefined
  );
};

/** A creative's link Destination. */
export const openCreativeTab = (url: string): void => {
  window.open(url, "_blank", "noopener");
};
