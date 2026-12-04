import { parseProsperSlip, type ProsperSlipDetails } from "./prosper-slip";

export type PreparedSlip = {
  base64: string;
  name: string;
  mime: string;
  previewUrl: string;
};

// Keep comfortably below Next.js Server Action 1 MB body limit after base64 encoding.
const maxSlipBytes = 700_000;

export async function prepareSlipForDrive(file: File): Promise<PreparedSlip> {
  if (!/^image\/(?:jpeg|png|webp|bmp|gif|tiff)$/i.test(file.type)) {
    throw new Error("Choose a PNG, JPEG, or WebP bank transfer screenshot.");
  }

  let prepared: File = file;
  if (file.size > maxSlipBytes) {
    const objectUrl = URL.createObjectURL(file);
    try {
      const image = new Image();
      image.src = objectUrl;
      await image.decode();

      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Could not resize this screenshot.");

      let resized: File | null = null;
      for (const [maxDimension, quality] of [[1800, 0.82], [1400, 0.72], [1100, 0.65]]) {
        const scale = Math.min(1, maxDimension / Math.max(image.naturalWidth, image.naturalHeight));
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
        if (blob && blob.size <= maxSlipBytes) {
          resized = new File([blob], file.name.replace(/\.[^.]+$/, "") + ".jpg", { type: "image/jpeg" });
          break;
        }
      }
      if (!resized) throw new Error("Screenshot is too large even after compression. Crop to the payment advice and retry.");
      prepared = resized;
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read screenshot file."));
    reader.onload = () => {
      const result = String(reader.result || "");
      const idx = result.indexOf(",");
      resolve(idx >= 0 ? result.slice(idx + 1) : result);
    };
    reader.readAsDataURL(prepared);
  });

  return {
    base64,
    name: prepared.name || "prosper-payment-advice.jpg",
    mime: prepared.type || "image/jpeg",
    previewUrl: URL.createObjectURL(prepared),
  };
}

export async function scanProsperSlip(photo: File, cancel: AbortSignal): Promise<ProsperSlipDetails> {
  const { createWorker } = await import("tesseract.js");
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(35_000)]);
  signal.throwIfAborted();

  const assets = new URL("/receipt-ocr/v7/", window.location.origin);
  let rejectScan!: (reason: unknown) => void;
  const interrupted = new Promise<never>((_, reject) => { rejectScan = reject; });
  const abort = () => rejectScan(signal.reason);
  signal.addEventListener("abort", abort, { once: true });

  const recognition = async () => {
    const worker = await createWorker(["eng", "tha"], 1, {
      workerPath: new URL("worker.min.js", assets).href,
      corePath: assets.href,
      langPath: assets.href,
      workerBlobURL: false,
      errorHandler: rejectScan,
    });
    const stop = () => { void worker.terminate(); };
    try {
      signal.throwIfAborted();
      signal.addEventListener("abort", stop, { once: true });
      const { data } = await worker.recognize(photo);
      return data.confidence >= 35 ? parseProsperSlip(data.text) : {};
    } finally {
      signal.removeEventListener("abort", stop);
      stop();
    }
  };

  try {
    return await Promise.race([recognition(), interrupted]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
