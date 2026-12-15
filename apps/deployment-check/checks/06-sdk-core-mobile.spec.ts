import { CheckFailure } from "../src/diagnostics.ts";
import { tierTest } from "../src/fixtures.ts";
import { describeMobileFileProblem, readMobileManifest } from "../src/sdk-core-mobile.ts";

const test = tierTest("sdk");

const MANIFEST_PATH = "/js/sdk/mobile.json";
const PROXY_HINT =
  "the image was built without SDK Core, or the proxy blocks /js/*; on split domains forward /js/* on PUBLIC_URL";

// Mobile SDKs read the manifest, download the file it names and run it only if the bytes match its
// SHA-256. Without both, every mobile app keeps running its bundled copy (ADR 0071).
test("SDK Core manifest and mobile file are served", async ({ api, config }) => {
  const manifestUrl = `${config.publicUrl}${MANIFEST_PATH}`;
  const manifest = readMobileManifest(
    await api.get(MANIFEST_PATH, { authenticated: false, origin: "publicUrl" }),
    manifestUrl
  );
  if ("problem" in manifest) {
    throw new CheckFailure("SDK Core", `GET ${MANIFEST_PATH} ${manifest.problem}`, PROXY_HINT);
  }

  for (const copy of manifest.copies) {
    const problem = describeMobileFileProblem(
      await api.getBytes(copy.url, { authenticated: false }),
      copy.sha256
    );
    if (problem) {
      throw new CheckFailure(
        "SDK Core",
        `GET ${copy.url} ${problem}`,
        "a CDN or proxy serves a stale or cut-off copy of /js/sdk/*; purge it, or check the deploy finished"
      );
    }
  }
});
