export const t0 = new Date("2026-01-01T00:00:00.000Z");

export const key = (id: string, keyName: string) => ({
  id,
  key: keyName,
  label: keyName.toUpperCase(),
  description: null,
  createdAt: t0,
  updatedAt: t0,
});
