"use server";

import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { hasSettleAccess } from "./access";
import type { FinanceRecord } from "./finance-model";

const scope = Buffer.from("subata-settle-finance-v1");
const maxPayload = 650000;

function key() {
  const value = process.env.SETTLE_HISTORY_KEY;
  return value && /^[a-f0-9]{64}$/i.test(value) ? Buffer.from(value, "hex") : null;
}

function valid(record: FinanceRecord) {
  if (!record || typeof record.id !== "string" || typeof record.reference !== "string" ||
      !record.id || !record.reference || record.reference.length > 100 ||
      typeof record.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(record.date)) return false;
  if (record.kind === "certificate") return true;
  const cents = (value: string) => typeof value === "string" && /^\d{1,14}$/.test(value);
  if (record.kind === "invoice") {
    return typeof record.customer === "string" && typeof record.email === "string" &&
      Number(record.expected) > 0 && cents(record.expected) && cents(record.withholding);
  }
  return record.kind === "payment" && typeof record.bankReference === "string" && record.bankReference.length > 0 &&
    cents(record.amount) && Number(record.amount) > 0 && (!record.evidence ||
      (typeof record.evidence === "string" && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(record.evidence)));
}

export async function sealFinanceRecord(record: FinanceRecord): Promise<string | null> {
  if (!(await hasSettleAccess()) || !valid(record)) return null;
  const secret = key();
  const data = Buffer.from(JSON.stringify(record));
  if (!secret || data.length > maxPayload) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secret, iv);
  cipher.setAAD(scope);
  const ciphertext = Buffer.concat([cipher.update(data), cipher.final()]);
  return [iv, cipher.getAuthTag(), ciphertext].map(part => part.toString("base64url")).join(".");
}

export async function openFinanceRecord(token: string): Promise<FinanceRecord | null> {
  if (!(await hasSettleAccess()) || typeof token !== "string" || token.length > 870000) return null;
  try {
    const secret = key();
    const parts = token.split(".").map(part => Buffer.from(part, "base64url"));
    if (!secret || parts.length !== 3 || parts[0].length !== 12 || parts[1].length !== 16) return null;
    const cipher = createDecipheriv("aes-256-gcm", secret, parts[0]);
    cipher.setAAD(scope);
    cipher.setAuthTag(parts[1]);
    const result = JSON.parse(Buffer.concat([cipher.update(parts[2]), cipher.final()]).toString()) as FinanceRecord;
    return valid(result) ? result : null;
  } catch {
    return null;
  }
}
