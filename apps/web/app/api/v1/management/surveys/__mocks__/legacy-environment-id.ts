import { vi } from "vitest";

const passthrough = <T>(value: T) => Promise.resolve(value);

export const addLegacyEnvironmentId = vi.fn(passthrough);
export const addLegacyEnvironmentIdBestEffort = vi.fn(passthrough);
export const addLegacyEnvironmentIdToList = vi.fn(passthrough);
