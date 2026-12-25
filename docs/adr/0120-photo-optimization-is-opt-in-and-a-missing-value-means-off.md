# Photo optimization is opt-in and a missing value means off

A File Upload question optimizes photos only when its `optimizePhotos` is `true`. A missing value means off, everywhere: existing questions, API v3 creates and updates, templates, and imports that don't set it. The editor starts a new question with the toggle off too. Because photo optimization drops metadata and originals for good (ADR 0119), it has to be the author's choice, and callers who never heard of the field keep today's behavior, so adding it is not a breaking change.

## Considered Options

- **On by default for new questions, API creates included** (what PR #10633 did): rejected. API clients would silently start storing smaller photos without metadata, which is a breaking change, and authors who never saw the toggle would lose data they can't get back.
- **On by default in the editor only, with the editor writing `true`**: deferred. It keeps the API safe, but an author who skips the help text still loses metadata. Revisit once fallback rates and bytes saved are known.

## Consequences

- Making a missing value mean on later is a breaking API change; turning the editor's default on later is not.
- Copies and Formbricks files carry the value; document and Qualtrics imports leave it off.
