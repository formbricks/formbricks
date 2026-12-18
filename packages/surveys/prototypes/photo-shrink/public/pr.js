// PROTOTYPE (ENG-8292): PR #10633's client (client.ts processInWorker), trimmed to one file.
// Same bootstrap, 30 s timeout and error codes. In the PR a failure shows the respondent an error;
// there is no fallback to the original.

const SOURCE_BYTES = 32 * 1024 * 1024;
const TIMEOUT_MS = 30_000;
const PHOTO_NAME = /\.(jpe?g|png|webp|heic)$/i;

const processInWorker = (file, maxBytes) =>
  new Promise((resolve, reject) => {
    const workerUrl = new URL("/pr-worker.js", location.href).href;
    const decoderUrl = new URL("/libheif.js", location.href).href;
    const bootstrapUrl = URL.createObjectURL(
      new Blob(
        [
          `Object.defineProperty(globalThis, "__FB_PHOTO_DECODER_URL__", { value: ${JSON.stringify(decoderUrl)} });\nimportScripts(${JSON.stringify(workerUrl)});`,
        ],
        { type: "text/javascript" }
      )
    );
    const worker = new Worker(bootstrapUrl);
    const finish = () => {
      clearTimeout(timer);
      worker.terminate();
      URL.revokeObjectURL(bootstrapUrl);
    };
    const timer = setTimeout(() => {
      finish();
      reject(new Error("timeout"));
    }, TIMEOUT_MS);
    worker.onerror = () => {
      finish();
      reject(new Error("unsupported"));
    };
    worker.onmessage = (event) => {
      finish();
      const { blob, error } = event.data;
      if (error || !(blob instanceof Blob)) {
        reject(new Error(error ?? "invalid"));
        return;
      }
      const name = `${file.name.replace(/\.[^.]*$/, "")}.${blob.type === "image/png" ? "png" : "jpg"}`;
      resolve(new File([blob], name, { type: blob.type, lastModified: file.lastModified }));
    };
    worker.postMessage({ file, maxBytes });
  });

export const prOptimize = async (file) => {
  if (!PHOTO_NAME.test(file.name)) return { file, outcome: "original", reason: "not_a_photo" };
  if (file.size > SOURCE_BYTES) return { file: null, outcome: "error", reason: "source_limit" };
  try {
    return { file: await processInWorker(file, SOURCE_BYTES), outcome: "optimized" };
  } catch (error) {
    return { file: null, outcome: "error", reason: error.message };
  }
};
