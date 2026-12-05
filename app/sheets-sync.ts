"use server";

import { books } from "./books";
import { hasSettleAccess } from "./access";
import type { TaxData } from "./tax-model";
import type { MasterLedger } from "./finance-model";

export type InvoiceSync = {
  requestId: string;
  invoiceNo?: string;
  series: "sales" | "prosper";
  date: string;
  customer: string;
  developer: string;
  buyer: string;
  project: string;
  unit: string;
  saleRef?: string;
  sellingPrice?: number;
  commissionBase?: number;
  rate?: number;
  commission?: number;
  bonus?: number;
  base: number;
  vat: number;
  gross: number;
  wht: number;
  net: number;
  periodStart?: string;
  periodEnd?: string;
  bankReference?: string;
  evidenceUrl?: string;
  overwrite?: boolean;
  snapshot: string;
};

function validBankDate(date: string) {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Bangkok" }).format(new Date());
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    date <= today &&
    Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().startsWith(date)
  );
}

export async function syncInvoice(invoice: InvoiceSync) {
  if (invoice.series === "sales") {
    try {
      const draft = JSON.parse(invoice.snapshot);
      if ((draft.saleInput || draft.developer === "sansiri") && draft.taxConfirmed !== true) {
        return { error: "Confirm the developer’s billing and tax instructions before issuing." };
      }
    } catch {
      return { error: "Reopen the draft and review the invoice." };
    }
  }
  if (invoice.series === "prosper") {
    try {
      const draft = JSON.parse(invoice.snapshot);
      if (!draft.confirmed || !validBankDate(draft.receivedOn)) {
        return { error: "Confirm the bank receipt date before issuing." };
      }
    } catch {
      return { error: "Check the receipt date and try again." };
    }
  }
  return callMaster({ action: "issue", invoice });
}

export async function backupInvoiceToSalesMaster(invoice: InvoiceSync) {
  return callMaster({ action: "backupInvoice", invoice });
}

export async function syncReceipt(receipt: {
  requestId: string;
  invoiceNo: string;
  date: string;
  amount: number;
  charges: number;
  customer?: string;
}) {
  if (!validBankDate(receipt.date)) return { error: "Enter the actual bank receipt date, today or earlier." };
  const payment = {
    id: receipt.requestId,
    date: receipt.date,
    amount: String(Math.round(receipt.amount * 100)),
    ref: receipt.invoiceNo,
  };
  const r = await books("payment", { ref: receipt.invoiceNo, payment });
  if (r.ok) {
    // Also mirror the collection to Sales Master Google Sheet as an automatic backup
    const backup = await callMaster({ action: "receipt", receipt });
    return {
      received: true,
      backedUp: Boolean(backup.received || backup.backedUp),
      backupWarning: backup.error,
      error: undefined,
    };
  }
  if (r.error !== "Invoice is outside the Settle books.") return { error: r.error, received: false };
  return callMaster({ action: "receipt", receipt });
}

export async function getTaxSummary() {
  return callMaster({ action: "taxSummary" });
}

export async function getSalesMasterLedger() {
  return callMaster({ action: "ledger" });
}

async function callMaster(
  payload: unknown
): Promise<{
  invoiceNo?: string;
  error?: string;
  received?: boolean;
  backedUp?: boolean;
  backupWarning?: string;
  ledger?: MasterLedger;
  taxData?: TaxData;
}> {
  if (!(await hasSettleAccess())) return { error: "Unlock Subata Settle before saving." };
  const url = process.env.SETTLE_SHEETS_URL;
  const secret = process.env.SETTLE_SHEETS_SECRET;
  if (!url || !secret) return { error: "Sales Master auto-backup is not configured in Vercel yet." };
  try {
    const response = await fetch(url, {
      method: "POST",
      body: JSON.stringify({ secret, payload }),
      headers: { "Content-Type": "application/json" },
      redirect: "follow",
      cache: "no-store",
      signal: AbortSignal.timeout(18000),
    });
    if (!response.ok) return { error: "Could not reach Sales Master. You can retry." };
    return await response.json();
  } catch {
    return { error: "Could not confirm Sales Master backup. Retry safely." };
  }
}
