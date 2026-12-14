# Authorization schema sources

Edit the numbered definition files in this directory, then run `pnpm authzed:schema:generate`.
The generator concatenates them in filename order into `authzed/schema.zed`; no permissions are rewritten.
The application, containers and digest checks continue to read that single canonical artifact.

`pnpm lint` and `pnpm authzed:validate` reject a stale generated artifact. Run `pnpm authzed:validate`
after a permission change to check the existing relationship assertions.
