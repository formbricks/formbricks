// PROTOTYPE (ENG-8292): the lean candidate with its decode + encode moved into a worker.
// The worker is built in memory from the function below, so no extra file is loaded.
// The size check stays on the page (an <img> is not available in workers). Any failure,
// including a blocked or missing worker, returns the original file.
import { readDisplaySize, SHRINKABLE } from "./lean.js";

function workerBody() {
  self.onmessage = async ({ data: { file, outW, outH, quality } }) => {
    const steps = {};
    let t = performance.now();
    const lap = (name) => {
      const now = performance.now();
      steps[name] = Math.round(now - t);
      t = now;
    };
    try {
      const bitmap = await createImageBitmap(file, {
        imageOrientation: "from-image",
        resizeWidth: outW,
        resizeHeight: outH,
        resizeQuality: "high",
      });
      lap("decode");
      const canvas = new OffscreenCanvas(outW, outH);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("no_canvas");
      ctx.drawImage(bitmap, 0, 0, outW, outH);
      bitmap.close();
      const blob = await canvas.convertToBlob({ type: "image/jpeg", quality });
      lap("encode");
      self.postMessage({ blob, steps });
    } catch (error) {
      self.postMessage({ error: error?.message ?? String(error), steps });
    }
  };
}

let workerUrl;
const runInWorker = (message, timeoutMs) =>
  new Promise((resolve, reject) => {
    workerUrl ??= URL.createObjectURL(new Blob([`(${workerBody})()`], { type: "text/javascript" }));
    const worker = new Worker(workerUrl);
    const timer = setTimeout(() => {
      worker.terminate();
      reject(new Error("timeout"));
    }, timeoutMs);
    const finish = () => {
      clearTimeout(timer);
      worker.terminate();
    };
    worker.onerror = () => {
      finish();
      reject(new Error("worker_failed"));
    };
    worker.onmessage = ({ data }) => {
      finish();
      if (data.error) reject(Object.assign(new Error(data.error), { steps: data.steps }));
      else resolve(data);
    };
    worker.postMessage(message);
  });

export const leanWorkerOptimize = async (file, { longEdge, quality, sourceCapBytes, timeoutMs }) => {
  const steps = {};
  try {
    if (!SHRINKABLE.test(file.name)) throw new Error("skipped_type");
    if (file.size > sourceCapBytes) throw new Error("over_source_cap");
    if (typeof Worker === "undefined") throw new Error("no_worker");
    const t = performance.now();
    const { width, height } = await readDisplaySize(file);
    steps.readSize = Math.round(performance.now() - t);
    const scale = Math.min(1, longEdge / Math.max(width, height));
    const outW = Math.max(1, Math.round(width * scale));
    const outH = Math.max(1, Math.round(height * scale));
    const { blob, steps: workerSteps } = await runInWorker({ file, outW, outH, quality }, timeoutMs);
    Object.assign(steps, workerSteps);
    if (!blob || blob.type !== "image/jpeg" || blob.size === 0) throw new Error("bad_output");
    if (blob.size >= file.size) throw new Error("not_smaller");
    const name = file.name.replace(/\.[^.]*$/, "") + ".jpg";
    return { file: new File([blob], name, { type: "image/jpeg", lastModified: file.lastModified }), outcome: "optimized", steps };
  } catch (error) {
    return { file, outcome: "original", steps, reason: error instanceof Error ? error.message : String(error) };
  }
};
