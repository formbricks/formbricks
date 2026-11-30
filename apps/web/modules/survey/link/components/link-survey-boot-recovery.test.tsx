import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test } from "vitest";
import {
  BOOT_FAILED_MESSAGE_ID,
  BOOT_WATCHDOG_SCRIPT,
  LINK_SURVEY_BOOTED_FLAG,
} from "@/modules/survey/link/lib/boot-recovery";
import { LinkSurveyBootRecovery } from "./link-survey-boot-recovery";

const bootedFlag = () => (window as unknown as Record<string, unknown>)[LINK_SURVEY_BOOTED_FLAG];

describe("LinkSurveyBootRecovery", () => {
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>)[LINK_SURVEY_BOOTED_FLAG];
  });

  test("renders the watchdog with the request's nonce, so the CSP needs no 'unsafe-inline'", () => {
    const { container } = render(
      <LinkSurveyBootRecovery
        nonce="test-nonce"
        message="This survey couldn't load."
        reloadLabel="Reload page"
      />
    );

    const script = container.querySelector("script");
    expect(script?.getAttribute("nonce")).toBe("test-nonce");
    expect(script?.innerHTML).toBe(BOOT_WATCHDOG_SCRIPT);
  });

  test("renders the translated message hidden, for the watchdog to reveal", () => {
    render(
      <LinkSurveyBootRecovery
        nonce={undefined}
        message="This survey couldn't load."
        reloadLabel="Reload page"
      />
    );

    const message = document.getElementById(BOOT_FAILED_MESSAGE_ID);
    expect(message?.hidden).toBe(true);
    expect(message).toHaveTextContent("This survey couldn't load.");
    expect(screen.getByRole("button", { name: "Reload page", hidden: true })).toBeInTheDocument();
  });

  test("marks the page booted once React has mounted it", () => {
    expect(bootedFlag()).toBeUndefined();

    render(<LinkSurveyBootRecovery nonce={undefined} message="m" reloadLabel="r" />);

    expect(bootedFlag()).toBe(true);
  });
});
