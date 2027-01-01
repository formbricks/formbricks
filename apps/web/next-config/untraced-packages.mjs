/**
 * Packages file tracing must leave out of the production image, for Next.js and for the API server alike.
 *
 * Jackson is configured exclusively with PostgreSQL (modules/ee/auth/saml/lib/jackson.ts). TypeORM's lazy
 * SQL Server driver would otherwise trace unused mssql/tedious code and vulnerable sprintf-js.
 * scripts/docker/verify-runtime.mjs fails the image build if one of them comes back.
 */
export const UNTRACED_PACKAGES = ["mssql", "tedious", "sprintf-js"];

/** Whether a traced file, as a path with forward slashes, belongs to one of those packages. */
export const isUntracedPackageFile = (file) =>
  UNTRACED_PACKAGES.some((name) => file.includes(`node_modules/${name}/`));
