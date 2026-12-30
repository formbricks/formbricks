# A removal override drops only what its parent never loads

A pnpm removal override (`"parent>name": "-"`) may drop a dependency of a package we ship only when all four hold:

- it is **scoped to the parent** that declares the name, never unscoped, so another package that needs the name still gets it;
- the name is **proven unused** by tracing the parent's runtime entry (its `exports`, `main` and `module`, not its `bin`) through the parent's own files;
- **CI guards it**: `pnpm removal-overrides:check`, part of `pnpm lint`, repeats that trace on every run and fails when a release of the parent starts importing the name from its runtime entry;
- its comment links an **upstream issue** (`# upstream: <url>`) asking the parent to move the name out, so the override has a way to go away.

We use it where a library ships a CLI or dev server inside the package we import at runtime (react-email's preview CLI and its socket.io chain, ENG-8653). The unscoped SQLite driver removals predate this decision and are exempted by name in the check.

## Considered Options

- **Wait for upstream to split the package**: keeps dozens of unused packages, and the advisories that come with them, in every install until it happens, if it does.
- **Vendor or fork the parent**: removes the dependencies but makes us maintain a fork of a library we use as is.
- **Unscoped removals**: drop the name for every consumer, including ones that load it, and fail only at runtime.

## Consequences

- A parent upgrade that starts loading a removed name fails `pnpm lint` instead of production. The check reads import specifiers written as string literals; a name built at runtime is invisible to it, and the parent's own tests (here, the email render suites) are the second line.
- A removed CLI is run through `pnpm dlx` at the parent's pinned version (`packages/email/scripts/preview.sh`).
- When upstream splits the package, the override and its block go away with the upgrade; the check fails on an override whose parent is no longer installed.
