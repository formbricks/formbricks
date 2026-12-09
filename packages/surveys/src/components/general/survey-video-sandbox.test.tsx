import { cleanup, waitFor } from "@testing-library/preact";
import { afterEach, expect, test } from "vitest";
import { buildSurvey, i18n, renderSurvey } from "./__fixtures__/rendered-survey";

/**
 * Survey videos are third-party players framed into the customer's page (ENG-7901). Each frame is
 * sandboxed: the players keep scripts and their own origin, and popups that escape the sandbox, but
 * lose top navigation, downloads, modals and pointer lock. The welcome card renders the surveys
 * package's media; an element header renders survey-ui's, so both copies are checked here.
 */
const PLAYER_SANDBOX = [
  "allow-popups",
  "allow-popups-to-escape-sandbox",
  "allow-presentation",
  "allow-same-origin",
  "allow-scripts",
];

const videoFrames = (): HTMLIFrameElement[] =>
  Array.from(document.querySelectorAll<HTMLIFrameElement>("iframe")).filter((frame) =>
    /youtube\.com|vimeo\.com|loom\.com/.test(frame.getAttribute("src") ?? "")
  );

const sandboxTokens = (frame: HTMLIFrameElement): string[] =>
  (frame.getAttribute("sandbox") ?? "").split(/\s+/).filter(Boolean).sort();

afterEach(() => {
  cleanup();
});

test("the welcome card plays its video in a sandboxed frame", async () => {
  renderSurvey(
    buildSurvey({
      welcomeCard: {
        enabled: true,
        headline: i18n("Welcome"),
        videoUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        timeToFinish: false,
        showResponseCount: false,
      },
      elements: [{ id: "q1", type: "openText", headline: i18n("Why?"), required: false, inputType: "text" }],
    })
  );

  await waitFor(() => expect(videoFrames()).toHaveLength(1));
  expect(videoFrames()[0].getAttribute("src")).toContain("https://www.youtube.com/embed/dQw4w9WgXcQ");
  expect(sandboxTokens(videoFrames()[0])).toEqual(PLAYER_SANDBOX);
});

test.each([
  ["Vimeo", "https://vimeo.com/76979871", "https://player.vimeo.com/video/76979871"],
  ["Loom", "https://www.loom.com/share/abc123", "https://www.loom.com/embed/abc123"],
])("an element plays its %s video in a sandboxed frame", async (_platform, videoUrl, embedUrl) => {
  renderSurvey(
    buildSurvey({
      elements: [
        { id: "q1", type: "openText", headline: i18n("Why?"), required: false, inputType: "text", videoUrl },
      ],
    })
  );

  await waitFor(() => expect(videoFrames().length).toBeGreaterThan(0));
  for (const frame of videoFrames()) {
    expect(frame.getAttribute("src")).toContain(embedUrl);
    expect(sandboxTokens(frame)).toEqual(PLAYER_SANDBOX);
  }
});
