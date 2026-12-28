/**
 * @vitest-environment jsdom
 */
import { act, createElement } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";
import { useTimeSince } from "./use-time-since";

const Probe = () => {
  const timeSince = useTimeSince();
  return timeSince("2026-12-14T23:45:00Z", "en-US");
};

afterEach(() => {
  vi.useRealTimers();
});

test("hydrates across a minute boundary and shows elapsed time on the viewer's clock", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-14T23:46:29Z"));
  const container = document.createElement("div");
  container.innerHTML = renderToString(createElement(Probe));
  const onRecoverableError = vi.fn();

  vi.setSystemTime(new Date("2026-12-14T23:46:31Z"));
  const root = await act(() => hydrateRoot(container, createElement(Probe), { onRecoverableError }));

  expect(onRecoverableError).not.toHaveBeenCalled();
  expect(container.textContent).toBe("2 minutes ago");
  act(() => root.unmount());
});
