import type { BetterAuthOptions } from "better-auth";
import { vi } from "vitest";

export const REDIS_ERROR = new Error("Socket closed unexpectedly");

export const createSecondaryStorageMock = () => {
  const values = new Map<string, string>();
  let failReads = false;

  return {
    storage: {
      get: vi.fn((key: string) => {
        if (failReads) return Promise.reject(REDIS_ERROR);
        return Promise.resolve(values.get(key) ?? null);
      }),
      getAndDelete: vi.fn((key: string) => {
        const value = values.get(key) ?? null;
        values.delete(key);
        return Promise.resolve(value);
      }),
      increment: vi.fn((key: string) => {
        const value = Number(values.get(key) ?? 0) + 1;
        values.set(key, String(value));
        return Promise.resolve(value);
      }),
      set: vi.fn((key: string, value: string) => {
        values.set(key, value);
        return Promise.resolve();
      }),
      delete: vi.fn((key: string) => {
        values.delete(key);
        return Promise.resolve();
      }),
    } satisfies BetterAuthOptions["secondaryStorage"],
    failReads: () => {
      failReads = true;
    },
    clear: () => {
      values.clear();
    },
  };
};
