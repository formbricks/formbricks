import { vi } from "vitest";

const passthrough = async <T>(value: T) => value;

export const addLegacyEnvironmentId = vi.fn(passthrough);
export const addLegacyEnvironmentIdBestEffort = vi.fn(passthrough);
export const addLegacyEnvironmentIdToList = vi.fn(passthrough);
