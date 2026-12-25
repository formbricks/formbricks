// Clear host settings before imports. Tests can pass an AIEnvironment or use vi.stubEnv.
for (const key of Object.keys(process.env)) {
  if (key.startsWith("AI_")) {
    delete process.env[key];
  }
}
