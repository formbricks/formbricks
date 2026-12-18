// PROTOTYPE (ENG-8292): the lean candidate. Browser image tools only, no worker, no extra script.
// Every failure returns the original file, so the worst case equals today.
// Returns { file, outcome, reason } where outcome is "optimized" or "original".

export const SHRINKABLE = /\.(jpe?g|heic|heif|webp)$/i; // PNG/GIF skipped: transparency, animation, screenshots

export const readDisplaySize = (file) =>
  new Promise((resolve, reject) => {
    // An <img> load reads the header and applies EXIF orientation without decoding the pixels.
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("cannot_read"));
    };
    img.src = url;
  });

const encode = async (bitmap, width, height, quality) => {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("no_canvas");
    ctx.drawImage(bitmap, 0, 0, width, height);
    return canvas.convertToBlob({ type: "image/jpeg", quality });
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("no_canvas");
  ctx.drawImage(bitmap, 0, 0, width, height);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
};

const shrink = async (file, { longEdge, quality, sourceCapBytes }, steps) => {
  let t = performance.now();
  const lap = (name) => {
    const now = performance.now();
    steps[name] = Math.round(now - t);
    t = now;
  };
  if (!SHRINKABLE.test(file.name)) throw new Error("skipped_type");
  if (file.size > sourceCapBytes) throw new Error("over_source_cap");
  if (typeof createImageBitmap === "undefined") throw new Error("no_createImageBitmap");
  const { width, height } = await readDisplaySize(file);
  lap("readSize");
  const scale = Math.min(1, longEdge / Math.max(width, height));
  const outW = Math.max(1, Math.round(width * scale));
  const outH = Math.max(1, Math.round(height * scale));
  // Resize while decoding so a 200 MP photo never becomes an 800 MB bitmap.
  const bitmap = await createImageBitmap(file, {
    imageOrientation: "from-image",
    resizeWidth: outW,
    resizeHeight: outH,
    resizeQuality: "high",
  });
  lap("decode");
  try {
    const blob = await encode(bitmap, outW, outH, quality);
    lap("encode");
    if (!blob || blob.type !== "image/jpeg" || blob.size === 0) throw new Error("bad_output");
    if (blob.size >= file.size) throw new Error("not_smaller");
    const name = file.name.replace(/\.[^.]*$/, "") + ".jpg";
    return new File([blob], name, { type: "image/jpeg", lastModified: file.lastModified });
  } finally {
    bitmap.close();
  }
};

export const leanOptimize = async (file, options) => {
  const steps = {};
  const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), options.timeoutMs));
  try {
    return { file: await Promise.race([shrink(file, options, steps), timeout]), outcome: "optimized", steps };
  } catch (error) {
    return { file, outcome: "original", steps, reason: error instanceof Error ? error.message : String(error) };
  }
};
