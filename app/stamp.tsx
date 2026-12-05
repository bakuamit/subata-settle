"use client";
import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import styles from "./preview.module.css";

export type StampValue = { image: string; size: number };

const MAX_STAMP_DATA_CHARS = 2400;

function encodeStampCanvas(source: CanvasImageSource, width: number, height: number, maxDim: number) {
  const scale = Math.min(1, maxDim / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);

  // Prefer compact WebP (preserves transparency when small); fall back to crisp white-bg JPEG if browser outputs huge PNG or exceeds budget.
  const webp = canvas.toDataURL("image/webp", 0.45);
  if (webp.startsWith("data:image/webp") && webp.length <= MAX_STAMP_DATA_CHARS) return webp;

  ctx.globalCompositeOperation = "destination-over";
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (const quality of [0.65, 0.5, 0.38]) {
    const jpeg = canvas.toDataURL("image/jpeg", quality);
    if (jpeg.length <= MAX_STAMP_DATA_CHARS) return jpeg;
  }
  return canvas.toDataURL("image/jpeg", 0.32);
}

export async function compactStamp(stamp?: StampValue): Promise<StampValue | undefined> {
  if (!stamp?.image) return undefined;
  if (stamp.image.length <= MAX_STAMP_DATA_CHARS) return stamp;
  try {
    const img = new Image();
    img.src = stamp.image;
    await img.decode();
    for (const dim of [140, 110, 90]) {
      const compact = encodeStampCanvas(img, img.naturalWidth || 160, img.naturalHeight || 160, dim);
      if (compact.length <= MAX_STAMP_DATA_CHARS || dim === 90) {
        return { image: compact, size: stamp.size };
      }
    }
  } catch {
    // Keep original if image decoding fails.
  }
  return stamp;
}

export function DirectorStamp({
  editorId,
  initial,
  onChange,
}: {
  editorId: string;
  initial?: StampValue;
  onChange?: (stamp: StampValue) => void;
}) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => setHost(document.getElementById(editorId)), [editorId]);
  const [image, setImage] = useState(initial?.image || "");
  const [size, setSize] = useState(Math.max(initial?.size || 40, 40));
  const [error, setError] = useState("");
  return (
    <div className={styles.director} style={{ position: "relative" }}>
      {image && (
        <img
          src={image}
          alt="Company stamp"
          style={{
            position: "absolute",
            bottom: "6mm",
            right: "4mm",
            width: size + "mm",
            height: size * 0.6 + "mm",
            objectFit: "contain",
          }}
        />
      )}
      <span>กรรมการ / Director</span>
      {host &&
        createPortal(
          <div className={styles.stampControls}>
            <label>
              Optional company stamp / signed seal
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (!f) return;
                  try {
                    if (f.size > 5_000_000 || !["image/png", "image/jpeg", "image/webp"].includes(f.type)) {
                      throw Error("Choose a PNG, JPEG or WebP under 5 MB.");
                    }
                    const bitmap = await createImageBitmap(f);
                    const encoded = encodeStampCanvas(bitmap, bitmap.width, bitmap.height, 140);
                    bitmap.close();
                    setImage(encoded);
                    onChange?.({ image: encoded, size });
                    setError("");
                  } catch (err) {
                    setError((err as Error).message);
                  }
                  e.target.value = "";
                }}
              />
            </label>
            {image && (
              <>
                <label>
                  Stamp size
                  <input
                    type="range"
                    min="12"
                    max="80"
                    value={size}
                    onChange={(e) => {
                      const nextSize = Number(e.target.value);
                      setSize(nextSize);
                      onChange?.({ image, size: nextSize });
                    }}
                  />
                </label>
                <button
                  type="button"
                  onClick={() => {
                    setImage("");
                    onChange?.({ image: "", size });
                  }}
                >
                  Remove stamp
                </button>
              </>
            )}
            {error && <p role="alert">{error}</p>}
          </div>,
          host
        )}
    </div>
  );
}
