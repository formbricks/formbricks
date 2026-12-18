/**
 * @vitest-environment jsdom
 */
import { act, createElement } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { useViewerTimeZone } from "./use-viewer-time-zone";

const Probe = () => createElement("span", null, useViewerTimeZone());

describe("useViewerTimeZone", () => {
  // A viewer away from UTC, so the server's zone and the browser's differ as they do in production.
  /* eslint-disable turbo/no-undeclared-env-vars -- the zone under test, not app config */
  let originalTimeZone: string | undefined;
  beforeEach(() => {
    originalTimeZone = process.env.TZ;
    process.env.TZ = "Europe/Berlin";
  });
  afterEach(() => {
    if (originalTimeZone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimeZone;
  });
  /* eslint-enable turbo/no-undeclared-env-vars */

  test("renders UTC on the server, whatever zone the runtime has", () => {
    expect(renderToString(createElement(Probe))).toBe("<span>UTC</span>");
  });

  test("hydrates the server's text without a mismatch, then shows the viewer's zone", async () => {
    const container = document.createElement("div");
    container.innerHTML = renderToString(createElement(Probe));
    const onRecoverableError = vi.fn();

    await act(() => {
      hydrateRoot(container, createElement(Probe), { onRecoverableError });
      return Promise.resolve();
    });

    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(container.textContent).toBe("Europe/Berlin");
  });
});
