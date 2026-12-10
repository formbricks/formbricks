# Documentation configuration

Mintlify resolves the navigation files referenced by docs.json at build time.

The redirects remain a flat array. Edit the bounded redirects-source files
and run node scripts/docs/generate-redirects.mjs from the repository root.
Commit redirects.generated.json with those changes. CI checks its freshness
with node scripts/docs/generate-redirects.mjs --check.
