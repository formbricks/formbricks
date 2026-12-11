# Topics browser services

The E2E workflow checks out pinned Hub and Taxonomy revisions outside the application checkout.
The caller must supply GitHub Actions secret `TAXONOMY_E2E_READ_TOKEN`: read-only Contents
access to `formbricks/taxonomy` only. Hub is public; Taxonomy is private. The checkout uses a
temporary askpass helper, removes it immediately, and clears the credential before dependency
installation or application startup. No authenticated remote URL is persisted.

`stack.py` creates a disposable local PostgreSQL database, applies real Goose/River migrations,
and starts the actual Hub API, River worker and Taxonomy HTTP application. Only the external
language-model and embedding provider uses deterministic synthetic responses. These tests establish
workflow integration; they do not establish provider quality, latency or cost.

The provider supports32 concurrent originals and produces a naturally generated two-level tree.
`TOPICS_E2E_REQUIRED=1` makes missing services fail the Topics journey. The monitored CI outbox worker
also processes real context delivery while that flag is set; unrelated recurring jobs remain disabled.
The supervisor writes its synthetic application settings only after readiness succeeds. It inherits
system tool locations and no provider/cloud credentials. Its shutdown stops only owned children and
removes only its own database. The workflow uploads service logs on failure and success.

Run `python3 scripts/topics-e2e/stack.py --help` for local arguments. Supply local PostgreSQL,
`goose`, `river`, the pinned Go toolchain, and a Taxonomy checkout with `uv sync --frozen` completed.
Use a disposable runtime directory. Import its `app.env` into the test application and Playwright
environment before starting them; do not overwrite an existing developer environment file.
