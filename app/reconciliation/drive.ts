import type { Evidence } from "./model";

export async function drive<T>(op: string, month: string, input: Record<string, unknown> = {}): Promise<T> {
  const response = await fetch("/api/reconciliation", {
    method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
    body: JSON.stringify({ ...input, op, month }),
  });
  const result = await response.json();
  if (!response.ok || result.error) throw Error(result.error || "Google Drive request failed.");
  return result;
}

export const imageMimes = ["image/png", "image/jpeg", "image/webp"];
export const sourceAccept = "image/png,image/jpeg,image/webp,application/pdf,.csv,.xlsx";

function mimeType(file: File) {
  if (/\.csv$/i.test(file.name)) return "text/csv";
  if (/\.xlsx$/i.test(file.name)) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  return file.type;
}

type Progress = { offset: number; file?: Evidence };
export async function uploadEvidence(month: string, key: string, file: File): Promise<Evidence> {
  if (!file.size || file.size > 100 * 1024 * 1024) throw Error("Choose a file from 1 byte to 100 MB.");
  const mime = mimeType(file);
  let result = await drive<Progress>("reconStart", month, { key, name: file.name, size: file.size, mime });
  while (result.offset < file.size) {
    const offset = result.offset;
    const bytes = new Uint8Array(await file.slice(offset, offset + 2 * 1024 * 1024).arrayBuffer());
    let binary = "";
    for (let i = 0; i < bytes.length; i += 32768) binary += String.fromCharCode(...bytes.subarray(i, i + 32768));
    result = await drive<Progress>("reconChunk", month, { key, offset, bytes: btoa(binary) });
    if (result.offset <= offset || result.offset > file.size) throw Error("Upload stalled. Retry the same file.");
  }
  if (!result.file) throw Error("Drive has not returned the finished file. Retry the same file.");
  return result.file;
}

export async function readEvidence(month: string, file: Evidence): Promise<Uint8Array<ArrayBuffer>> {
  if (file.size > 100 * 1024 * 1024) throw Error("File exceeds the 100 MB export limit.");
  const output = new Uint8Array(file.size);
  for (let offset = 0; offset < file.size;) {
    const part = await drive<{ bytes: string; next: number; size: number }>("reconRead", month, { id: file.id, offset });
    const bytes = Uint8Array.from(atob(part.bytes), char => char.charCodeAt(0));
    if (part.size !== file.size || part.next <= offset || part.next > file.size || bytes.length !== part.next - offset) {
      throw Error("Drive returned incomplete evidence.");
    }
    output.set(bytes, offset);
    offset = part.next;
  }
  return output;
}

export function driveId(input: string) {
  const text = input.trim();
  if (/^[\w-]{15,150}$/.test(text)) return text;
  try {
    const url = new URL(text);
    if (url.protocol === "https:" && ["drive.google.com", "docs.google.com"].includes(url.hostname)) {
      const id = url.pathname.match(/\/d\/([\w-]{15,150})(?:\/|$)/)?.[1] ?? url.searchParams.get("id");
      if (/^[\w-]{15,150}$/.test(id ?? "")) return id;
    }
  } catch {}
  return "";
}
