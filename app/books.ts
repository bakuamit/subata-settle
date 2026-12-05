import "server-only";
import { hasSettleAccess } from "./access";
import type { EncryptedInvoice } from "./history-types";

export type BookRow = {
  id: string;
  copy?: EncryptedInvoice;
  source?: EncryptedInvoice;
  deleted?: boolean;
  number: string;
  date?: string;
  vat?: string;
  wht?: string;
  net?: string;
  periodStart?: string;
  periodEnd?: string;
  payments: { id: string; ref: string; amount: string; date: string; bankReference?: string; evidenceUrl?: string }[];
};

export type BookStorage = {
  usedBytes: number;
  limitBytes: number;
  percentUsed: number;
};

export async function books(op: string, data: Record<string, unknown> = {}) {
  if (!(await hasSettleAccess())) throw Error("Your session expired. Unlock Settle again and retry.");
  const url = process.env.SETTLE_BOOKS_URL;
  const secret = process.env.SETTLE_OFFICE_SECRET;
  if (!url || !secret) throw Error("Invoice storage is unavailable.");
  try {
    const res = await fetch(url, {
      method: "POST",
      body: JSON.stringify({ secret, payload: { action: "books", op, ...data } }),
      cache: "no-store",
      signal: AbortSignal.timeout(16000),
    });
    if (!res.ok) throw Error();
    const result = await res.json();
    if (result.error) return { error: String(result.error) } as Result;
    return result as Result;
  } catch {
    throw Error("Invoice storage did not confirm the request. Retry this same draft safely.");
  }
}

type Result = {
  error?: string;
  ok?: boolean;
  invoiceNo?: string;
  rows?: BookRow[];
  taxPayments?: Record<string, string>;
  storage?: BookStorage;
};
