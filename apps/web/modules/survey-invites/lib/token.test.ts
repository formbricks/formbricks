import { describe, expect, test, vi } from "vitest";
import { isSurveyInviteTokenShape, issueSurveyInviteToken } from "./token";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/constants", () => ({ ENCRYPTION_KEY: "a".repeat(64) }));

describe("survey invite tokens (ADR 0091)", () => {
  test("a token is 22 letters and digits, with no `-` or `_` a mail app could cut off", () => {
    for (let i = 0; i < 200; i += 1) {
      expect(issueSurveyInviteToken().token).toMatch(/^[0-9A-Za-z]{22}$/);
    }
  });

  test("tokens are random, not repeated", () => {
    const tokens = new Set(Array.from({ length: 500 }, () => issueSurveyInviteToken().token));
    expect(tokens.size).toBe(500);
  });

  test("the stored copy is encrypted, not the token itself", () => {
    const { token, encrypted } = issueSurveyInviteToken();
    expect(encrypted).not.toContain(token);
  });

  test("only 22 letters and digits have the shape of a token", () => {
    expect(isSurveyInviteTokenShape("Q8xT2mVb7LpZ4nRc9KdWfA")).toBe(true);
    expect(isSurveyInviteTokenShape("Q8xT2mVb7LpZ4nRc9KdWf")).toBe(false);
    expect(isSurveyInviteTokenShape("Q8xT2mVb7LpZ4nRc9KdWfA1")).toBe(false);
    expect(isSurveyInviteTokenShape("Q8xT2mVb7LpZ4nRc9KdW-A")).toBe(false);
  });
});
