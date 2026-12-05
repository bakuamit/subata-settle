"use client";
import { createPortal } from "react-dom";
import { useEffect, useState } from "react";
import styles from "./preview.module.css";

export type StampValue = { image: string; size: number };

export const BUILTIN_STAMP_KEY = "builtin";
export const DEFAULT_STAMP_SIZE = 56;
const STAMP_SRC = "/api/company-stamp";

export async function compactStamp(stamp?: StampValue): Promise<StampValue | undefined> {
  if (!stamp?.image) return undefined;
  if (stamp.image === BUILTIN_STAMP_KEY) return { image: BUILTIN_STAMP_KEY, size: DEFAULT_STAMP_SIZE };
  // Convert legacy inline data URL stamps into lightweight builtin reference when possible, or preserve compactly.
  return { image: stamp.image, size: DEFAULT_STAMP_SIZE };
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

  const [stampImage, setStampImage] = useState(initial?.image || "");
  const [loadError, setLoadError] = useState("");
  const enabled = Boolean(stampImage);
  const imgSrc = stampImage === BUILTIN_STAMP_KEY ? STAMP_SRC : stampImage;

  function toggleStamp(checked: boolean) {
    setLoadError("");
    if (checked) {
      const next: StampValue = { image: BUILTIN_STAMP_KEY, size: DEFAULT_STAMP_SIZE };
      setStampImage(BUILTIN_STAMP_KEY);
      onChange?.(next);
    } else {
      setStampImage("");
      onChange?.({ image: "", size: DEFAULT_STAMP_SIZE });
    }
  }

  return (
    <div className={styles.director} style={{ position: "relative" }}>
      {enabled && imgSrc && (
        <img
          src={imgSrc}
          alt="Subata Holdings company stamp and director signature"
          onError={() =>
            setLoadError("Could not load the built-in company stamp yet. Deploy the Finance Master Apps Script once and retry.")
          }
          style={{
            position: "absolute",
            bottom: "5mm",
            right: "3mm",
            width: DEFAULT_STAMP_SIZE + "mm",
            height: Math.round(DEFAULT_STAMP_SIZE * 0.62) + "mm",
            objectFit: "contain",
          }}
        />
      )}
      <span>กรรมการ / Director</span>
      {host &&
        createPortal(
          <div className={styles.stampControls}>
            <label className={styles.stampToggle}>
              <input
                type="checkbox"
                checked={enabled}
                onChange={(e) => toggleStamp(e.target.checked)}
              />
              <span>Insert company stamp &amp; signed seal</span>
            </label>
            {loadError && <p role="alert">{loadError}</p>}
          </div>,
          host
        )}
    </div>
  );
}
