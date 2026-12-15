# Photo optimization release gates (ENG-6863)

The implementation uses one internal profile: 2560 px long edge, JPEG quality 0.9, no upscaling.
This profile is provisional until the representative-phone evaluation below passes. Synthetic fixture
measurements prove the pipeline, not NIQ savings, receipt readability, or production offline sync.

## Budgets

`packages/surveys/src/lib/photo-optimization/limits.ts` owns the limits: 32 MiB source and output,
64 million pixels, 32768 px per dimension, 1 MiB metadata, 4096 container/IFD entries, 8 HEIC container
levels, 64 metadata ranges, 32 bytes per capture-time tag, one active processing worker, 30 seconds
per file, 25 active/waiting processing files across questions, 25 retained upload jobs per question,
and 256 MiB of retained photo bytes across questions. Each signing/storage upload attempt has a five-minute
deadline; cancellation aborts both network stages, releases submission, and retains prepared bytes for retry.
Both metadata-reader passes cap decompressed metadata at 1 MiB. A server-issued retry capability,
bound to the workspace, question, file and output namespace, renews the same object key for up to 24 hours;
its expiry never extends. Retrying an unknown storage outcome cannot create a second object. Expired or
invalid capabilities fail closed; reselect the file to start a new job. Retry state is memory-only.
Network uploads may overlap. Failed preparation retains its source for retry; failed network uploads
retain prepared bytes only. Success, removal and unmount release retained bytes. Non-photo uploads
keep their existing limits. Encoding makes one attempt; a larger sanitized image is accepted within
the final cap, never replaced with the source.

## Required evidence before rollout

- Obtain approved real iPhone HEIC and Android photos, including portrait orientation, HDR/color,
  receipts, barcodes, dark scenes, GPS metadata, missing timestamps, alpha and large dimensions.
  Do not commit customer photos, filenames or GPS values. Compare 2048/2560 px and 0.8/0.9 quality on
  representative phones and constrained networks, with repeated cold/warm runs and median/tail byte
  counts and processing/upload durations. Record available memory/stall observations and have the
  evidence owner approve readability. Record the selected profile and acceptance thresholds here.
- Verify current supported Safari/iOS, Android Chrome, embeds and WebViews with both ESM and UMD
  bundles. Check orientation exactly once, especially EXIF-only HEIC rotation versus HEIF container
  transforms (EXIF-only rotated HEIC is refused as ambiguous), color/HDR, worker interruption, and CSP refusal. Current synthetic tests do not establish
  those device guarantees. The HEIF orientation policy follows [libheif's container-transform guidance](https://github.com/strukturag/libheif/issues/227); EXIF Orientation is never re-applied on top of a HEIF transform. An unsupported environment must fail that file without an original fallback.
- Verify attachment export/ZIP and deletion with optimized scoped keys on the target storage setup.
  Parser/cleanup tests and the browser's real storage download cover the key shape, not every deployed
  export/storage configuration. Measure attachment bytes separately from ENG-6862 archive delivery.

## Deployment order

Publish compatible backend validation for the optional fields and retry capabilities, optimized namespace and historical
response URLs before serving default-on editor/runtime clients. Publish every content-hashed worker
and decoder asset, verify CDN/self-hosted responses and Turbo cache restoration, then expose the clients.
Use a backend-first release or an atomic traffic cutover after all compatible pods and assets are ready;
do not expose default-on clients to a mixed pool containing older signing/response validators.
Retain published content-hashed assets on the asset host for the lifetime of cached clients; build output pruning is not an asset-retention service. No migration or new environment variable is required. The separately loaded decoder's redistribution
notices are served at `/js/fb-photo-licenses.txt` alongside its asset.

Pilot new questions and an explicitly enabled existing question. Record aggregate bytes, durations,
failure codes and retries without content, file names or metadata. This change does not add image
telemetry or durable offline sync. Disabling the question's setting stops future processing but preserves
historical optimized URLs; it cannot recover discarded originals. A code rollback must preserve the
new namespace's response/read compatibility or keep affected surveys on compatible servers. Arbitrary
API clients and old bundles do not constitute a server-enforced metadata-sanitization guarantee.
