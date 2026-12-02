import { parseReceipt } from "./receipt-details";

export async function scanReceipt(photo: File, cancel: AbortSignal) {
  const { createWorker } = await import("tesseract.js");
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(30_000)]);
  signal.throwIfAborted();

  const assets = new URL("/receipt-ocr/v7/", window.location.origin);
  let rejectScan!: (reason: unknown) => void;
  const interrupted = new Promise<never>((_, reject) => { rejectScan = reject; });
  const abort = () => rejectScan(signal.reason);
  signal.addEventListener("abort", abort, { once: true });

  const recognition = async () => {
    const worker = await createWorker(["eng", "tha", "hin"], 1, {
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
      return data.confidence >= 45 ? parseReceipt(data.text) : {};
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
