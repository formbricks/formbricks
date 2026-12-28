/** Cube writes instants in UTC without saying so; read as they are, they would fall in the server's zone. */
export const toIsoInstant = (value: string): string =>
  /(?:Z|[+-]\d\d:?\d\d)$/.test(value) ? value : `${value}Z`;
