"use server";

import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import { books, type BookRow } from "./books";
import { invoiceTotals } from "./finance-model";
import { hasSettleAccess } from "./access";
import { prosperPeriod } from "./prosper-amounts";
import type { EditableInvoice, EncryptedInvoice, InvoiceCopy } from "./history-types";

const idPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const maxPlaintext = 64000;
const maxDecodeToken = 400000;
const maxDecodePlaintext = 300000;

function historyKey() {
  const value = process.env.SETTLE_HISTORY_KEY;
  return value && /^[a-f0-9]{64}$/i.test(value) ? Buffer.from(value, "hex") : null;
}

function decode(copy: EncryptedInvoice, key: Buffer, relaxIssued = false): EditableInvoice | null {
  try {
    if (!copy || !idPattern.test(copy.id) || typeof copy.token !== "string" || copy.token.length > maxDecodeToken) return null;
    const compressed = copy.token.startsWith("z.");
    const parts = (compressed ? copy.token.slice(2) : copy.token)
      .split(".")
      .map((part) => Buffer.from(part, "base64url"));
    if (parts.length !== 3 || parts[0].length !== 12 || parts[1].length !== 16) return null;
    const cipher = createDecipheriv("aes-256-gcm", key, parts[0]);
    cipher.setAuthTag(parts[1]);
    const decrypted = Buffer.concat([cipher.update(parts[2]), cipher.final()]);
    const data = JSON.parse(
      (compressed ? inflateRawSync(decrypted, { maxOutputLength: maxDecodePlaintext }) : decrypted).toString()
    ) as EditableInvoice;
    return data.id === copy.id && data.savedAt === copy.savedAt && (relaxIssued || Boolean(data.invoiceNo) === copy.issued)
      ? data
      : null;
  } catch {
    return null;
  }
}

function reconstructFromBookRow(row: BookRow): EditableInvoice | null {
  if (!row.number || !row.id) return null;
  const isProsper = Boolean(row.periodStart && row.periodEnd) || /^INV-\d{4}-\d{2}[AB]-\d{3}$/i.test(row.number);
  if (!isProsper) return null;
  const payment = (row.payments || [])[0];
  const netSatang = Number(row.net || payment?.amount || 0);
  const amountText = Number.isFinite(netSatang) && netSatang > 0 ? (netSatang / 100).toFixed(2) : "";
  const date = row.date || payment?.date || "";
  const period =
    row.periodStart && row.periodEnd
      ? { start: row.periodStart, end: row.periodEnd }
      : prosperPeriod(payment?.date || date);
  const savedAt = row.copy?.savedAt || (date ? Date.parse(date + "T00:00:00Z") : 0) || Date.now();
  return {
    id: row.id,
    invoiceNo: row.number,
    series: "prosper",
    date,
    period,
    amountText,
    basis: "owner-inclusive",
    receivedOn: payment?.date || date,
    bankReference: payment?.bankReference,
    evidenceUrl: payment?.evidenceUrl,
    savedAt,
  };
}

async function syncArchive(local: EncryptedInvoice[]) {
  const url = process.env.SETTLE_SHEETS_URL;
  const secret = process.env.SETTLE_SHEETS_SECRET;
  if (!url || !secret) return null;
  try {
    const response = await fetch(url, {
      method: "POST",
      body: JSON.stringify({ secret, payload: { action: "invoiceHistory", records: local } }),
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return null;
    const result = await response.json();
    return Array.isArray(result.records) ? (result.records as EncryptedInvoice[]) : null;
  } catch {
    return null;
  }
}

function seal(copy: InvoiceCopy, key: Buffer) {
  if (!idPattern.test(copy.id) || !["sales", "prosper"].includes(copy.series)) {
    throw Error("Invalid sale reference.");
  }
  const savedAt = Date.now();
  const bytes = Buffer.from(JSON.stringify({ ...copy, savedAt }));
  if (bytes.length > maxPlaintext) throw Error("Sale notes exceed the storage limit.");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(deflateRawSync(bytes, { level: 9 })), cipher.final()]);
  return {
    id: copy.id,
    savedAt,
    issued: Boolean(copy.invoiceNo),
    token: "z." + [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64url")).join("."),
  };
}

async function persistBook(copy: InvoiceCopy, approve: boolean, confirmed: boolean, overwriteApproved = false) {
  if (!(await hasSettleAccess())) throw Error("Unlock Subata Settle and retry.");
  const key = historyKey();
  if (!key) throw Error("Invoice encryption key is unavailable.");
  if (!overwriteApproved && copy.invoiceNo) throw Error("Approved invoices require Edit mode to overwrite.");
  if (overwriteApproved && !copy.invoiceNo) throw Error("Only approved invoices can be overwritten here.");
  const record = seal(copy, key);
  const sale = copy.series === "sales" ? copy : null;
  const date = copy.series === "sales" ? copy.details.date : copy.date;
  const totals = invoiceTotals(copy);
  const validateRequired = approve || overwriteApproved;
  if (
    validateRequired &&
    ((sale && !/^[A-Z]{3}$/.test(sale.details.projectCode || "")) ||
      !confirmed ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      totals.gross <= BigInt(0) ||
      (sale &&
        (!sale.billTo.trim() ||
          !sale.details.client.trim() ||
          !sale.details.unit.trim() ||
          !sale.details.reference.trim() ||
          !sale.details.address.trim() ||
          !sale.details.taxId.trim() ||
          sale.lines.some((l, i) => l.amount.trim() && (!l.description.trim() || !totals.lines[i])))) ||
      (copy.series === "prosper" && (!copy.receivedOn || !copy.period.start || copy.period.end < copy.period.start)))
  ) {
    throw Error("Check the required invoice fields and confirm before saving.");
  }
  const unitKey =
    sale && sale.details.reference.trim() && sale.details.unit.trim()
      ? createHash("sha256")
          .update([sale.details.reference, sale.details.unit].map((x) => x.trim().toLowerCase()).join("|"))
          .digest("hex")
      : "";
  const payload = {
    id: copy.id,
    copy: record,
    source: !overwriteApproved && sale?.saleInput ? seal({ ...copy, stamp: undefined }, key) : undefined,
    unitKey,
    date,
    unit: sale?.details.unit,
    projectCode: sale?.details.projectCode,
    series: copy.series,
    fingerprint: createHash("sha256").update(JSON.stringify(copy)).digest("hex"),
    vat: totals.vat.toString(),
    wht: totals.withholding.toString(),
    net: totals.net.toString(),
    ...(copy.series === "prosper"
      ? {
          periodStart: copy.period.start,
          periodEnd: copy.period.end,
          receivedOn: copy.receivedOn,
          bankReference: copy.bankReference,
          evidenceUrl: copy.evidenceUrl,
        }
      : {}),
  };
  const op = overwriteApproved ? "update" : approve ? "approve" : "save";
  const result = await books(op, payload).catch((error: unknown) => {
    const unavailable = error instanceof Error && error.message === "Invoice storage is unavailable.";
    const unconfirmedSale =
      Boolean(sale?.saleInput) &&
      error instanceof Error &&
      error.message === "Invoice storage did not confirm the request. Retry this same draft safely.";
    if (approve || overwriteApproved || (!unavailable && !unconfirmedSale)) {
      throw error;
    }
    // The encrypted draft can still be reviewed and retried under the same ID.
    return null;
  });
  if (!result) return { record, shared: false, invoiceNo: undefined };
  if (result.error || (!result.ok && !result.invoiceNo)) {
    throw Error(result.error || "Storage did not confirm the save.");
  }
  const finalRecord =
    approve && result.invoiceNo && !copy.invoiceNo
      ? seal({ ...copy, invoiceNo: result.invoiceNo }, key)
      : record;
  return { record: finalRecord, shared: true, invoiceNo: result.invoiceNo };
}

export async function saveEditableInvoice(copy: InvoiceCopy) {
  try {
    return { ...(await persistBook(copy, false, false, false)), error: "" };
  } catch (e) {
    return { error: (e as Error).message, record: undefined, shared: false };
  }
}

export async function approveInvoice(copy: InvoiceCopy, confirmed: boolean) {
  try {
    const res = await persistBook(copy, true, confirmed, false);
    return { invoiceNo: res.invoiceNo, record: res.record, error: "" };
  } catch (e) {
    return { invoiceNo: undefined, record: undefined, error: (e as Error).message };
  }
}

export async function updateApprovedInvoice(copy: InvoiceCopy) {
  try {
    const res = await persistBook(copy, false, true, true);
    return { invoiceNo: res.invoiceNo ?? copy.invoiceNo, record: res.record, error: "" };
  } catch (e) {
    return { invoiceNo: undefined, record: undefined, error: (e as Error).message };
  }
}

export async function deleteDraft(record: EditableInvoice) {
  if (record.invoiceNo || !historyKey() || !(await hasSettleAccess())) {
    return { error: "Only unapproved drafts can be deleted." };
  }
  return books("delete", { id: record.id, source: seal(record, historyKey()!) });
}

export async function deleteTestInvoice(record: EditableInvoice) {
  if (!record.invoiceNo || !(await hasSettleAccess())) return { error: "Choose an approved test invoice." };
  return books("deleteTest", { id: record.id, confirmed: true });
}

export async function bookOverview() {
  const result = await books("list");
  return { ...result, rows: result.rows?.filter((r) => !r.deleted) };
}

export async function checkProsperDuplicate(periodStart: string, periodEnd: string, expectedNo?: string) {
  if (!(await hasSettleAccess())) return { exists: false as const };
  try {
    const result = await books("list");
    const active = (result.rows || []).filter((r) => !r.deleted && r.number);
    const match = active.find(
      (r) =>
        (expectedNo && r.number === expectedNo) ||
        (r.periodStart === periodStart && r.periodEnd === periodEnd)
    );
    if (!match) return { exists: false as const };
    const payment = (match.payments || []).find((p) => p.evidenceUrl);
    return {
      exists: true as const,
      invoiceNo: match.number,
      evidenceUrl: payment?.evidenceUrl,
    };
  } catch {
    return { exists: false as const };
  }
}

export async function setTaxPaid(month: string, date: string) {
  return books("tax", { month, date });
}

export async function openEditableInvoices(local: EncryptedInvoice[], includeShared: boolean) {
  if (!(await hasSettleAccess())) {
    return { records: [], shared: false, rows: [], taxPayments: {}, storage: undefined };
  }
  const key = historyKey();
  if (!key) {
    return { records: [], shared: false, rows: [], taxPayments: {}, storage: undefined };
  }
  const verified = local.slice(0, 20).flatMap((record) => {
    const plain = decode(record, key, true);
    return plain ? [{ record, plain }] : [];
  });
  const [shared, currentBooks] = await Promise.all([
    includeShared ? syncArchive([]) : null,
    books("list"),
  ]);
  if (currentBooks.error) throw Error(currentBooks.error);
  const records = new Map(verified.map(({ plain }) => [plain.id, plain]));
  for (const copy of shared ?? []) {
    const plain = decode(copy, key, true);
    const current = plain && records.get(plain.id);
    if (plain && (!current || (!current.invoiceNo && (plain.invoiceNo || plain.savedAt > current.savedAt)))) {
      records.set(plain.id, plain);
    }
  }
  const activeRows = (currentBooks.rows || []).filter((r) => !r.deleted);
  for (const row of currentBooks.rows || []) {
    if (row.deleted) {
      records.delete(row.id);
      continue;
    }
    const plain =
      (row.copy && decode(row.copy, key, true)) ||
      (row.source && decode(row.source, key, true)) ||
      reconstructFromBookRow(row);
    if (plain) records.set(row.id, { ...plain, invoiceNo: row.number || plain.invoiceNo || undefined });
  }
  return {
    records: [...records.values()].sort((a, b) => b.savedAt - a.savedAt),
    shared: shared !== null || Array.isArray(currentBooks.rows),
    rows: activeRows,
    taxPayments: currentBooks.taxPayments || {},
    storage: currentBooks.storage,
  };
}
