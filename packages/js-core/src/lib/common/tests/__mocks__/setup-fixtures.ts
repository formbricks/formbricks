import { type Mock, vi } from "vitest";
import type { TConfig, TConfigUpdateInput } from "@/types/config";

interface StatefulConfigMock {
  get: Mock;
  update: Mock;
  resetConfig: Mock;
  read: () => TConfig | undefined;
}

// Stateful stand-in for Config: `get()` returns what `Config` loaded from storage (`saved`), throws once
// that is reset, and then returns the last value written, like the real one. A mock whose `get()` always
// throws cannot observe whether state survived the migration at all, which is the whole question these
// tests ask.
export const createStatefulConfigMock = (saved?: unknown): StatefulConfigMock => {
  let stored = saved as TConfig | undefined;

  return {
    get: vi.fn(() => {
      if (!stored) throw new Error("config is null");
      return stored;
    }),
    update: vi.fn((next: TConfigUpdateInput) => {
      stored = { ...next, status: { value: "success", expiresAt: null } };
    }),
    resetConfig: vi.fn(() => {
      stored = undefined;
    }),
    read: () => stored,
  };
};

// `Config` parses storage once, and the migration reads that parse through `get()` (ENG-3777). These
// mocks drop what they are given, so `get()` throws for every later call, as after `resetConfig()`.
export const savedOnce = (saved: unknown): Mock =>
  vi
    .fn()
    .mockReturnValueOnce(saved)
    .mockImplementation(() => {
      throw new Error("no config found");
    });
