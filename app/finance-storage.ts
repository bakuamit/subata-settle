"use client";

import { openFinanceRecord, sealFinanceRecord } from "./finance-actions";
import type { FinanceRecord } from "./finance-model";

type Stored = { id: string; token: string };

async function database() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("subata-settle-finance", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("records", { keyPath: "id" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function loadFinanceRecords() {
  const db = await database();
  try {
    const stored = await new Promise<Stored[]>((resolve, reject) => {
      const request = db.transaction("records").objectStore("records").getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const records: FinanceRecord[] = [];
    for (let i = 0; i < stored.length; i += 8) {
      const batch = await Promise.all(stored.slice(i, i + 8).map(item => openFinanceRecord(item.token)));
      if (batch.some(record => !record)) throw new Error("Unlock Settle again to open the saved finance records.");
      for (const record of batch) if (record) records.push(record);
    }
    return records;
  } finally { db.close(); }
}

export async function saveFinanceRecord(record: FinanceRecord) {
  const token = await sealFinanceRecord(record);
  if (!token) throw new Error("Could not save this record. Check the fields or unlock Settle again.");
  const db = await database();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction("records", "readwrite");
      transaction.objectStore("records").add({ id: record.id, token });
      transaction.oncomplete = () => resolve();
      transaction.onabort = () => reject(transaction.error);
      transaction.onerror = () => reject(transaction.error);
    });
  } finally { db.close(); }
}

export async function prepareEvidence(file: File) {
  if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 20_000_000) {
    throw new Error("Choose a PNG, JPEG or WebP screenshot up to 20 MB.");
  }
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not read the screenshot.");
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const image = canvas.toDataURL("image/jpeg", 0.8);
    if (image.length > 620000) throw new Error("This screenshot is too detailed. Crop it to the transaction and try again.");
    return image;
  } finally { bitmap.close(); }
}
