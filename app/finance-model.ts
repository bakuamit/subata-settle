import { calculateInvoice, parseAmount, resolvePercentage, formatAmount } from "./amounts";
import { calculateProsperInvoice } from "./prosper-amounts";
import { profiles } from "./vendors";
import type { EditableInvoice, InvoiceCopy } from "./history-types";

export type TrackedInvoice = {
  kind: "invoice"; id: string; reference: string; customer: string; date: string;
  expected: string; withholding: string; email: string; developer?: string;
};
export type BankPayment = {
  kind: "payment"; id: string; reference: string; date: string; bankReference: string;
  amount: string; evidence?: string; evidenceName?: string; evidenceUrl?: string;
};
export type Certificate = { kind: "certificate"; id: string; reference: string; date: string };
export type FinanceRecord = TrackedInvoice | BankPayment | Certificate;

export function invoiceTotals(copy: InvoiceCopy) {
  return copy.series === "prosper"
    ? calculateProsperInvoice(parseAmount(copy.amountText), copy.basis)
    : calculateInvoice(copy.lines.map(line => ({
      amount: line.method === "fixed" ? parseAmount(line.amount) :
        resolvePercentage(parseAmount(copy.sellingPriceText), parseAmount(copy.customPriceText),
          line.amount, copy.priceBasis, line.basis, copy.developer === "sansiri" && !copy.sansiriTerms)?.amount ?? null,
      basis: line.basis,
    })), copy.withholding, copy.sansiriTerms);
}

export function invoiceFromHistory(copy: EditableInvoice): TrackedInvoice | null {
  if (!copy.invoiceNo) return null;
  const totals = invoiceTotals(copy);
  return {
    kind: "invoice", id: copy.id, reference: copy.invoiceNo,
    customer: copy.series === "prosper" ? "Prosper Hospitality Co., Ltd." : copy.billTo,
    developer: copy.series === "prosper" ? "prosper" : copy.developer,
    date: copy.series === "prosper" ? copy.date : copy.details.date,
    expected: totals.net.toString(), withholding: totals.withholding.toString(), email: "",
  };
}

export type MasterLedger = {
  invoices: { reference: string; customer: string; date: string; expected: string; withholding: string; received: string }[];
  postedIds: string[];
};

export function buildLedger(history: EditableInvoice[], records: FinanceRecord[], master?: MasterLedger) {
  const canonical = new Map(master?.invoices.map(invoice => [invoice.reference.toUpperCase(), invoice]));
  const posted = new Set(master?.postedIds);
  const invoices = new Map(history.flatMap(copy => {
    const invoice = invoiceFromHistory(copy);
    return invoice ? [[invoice.reference.toUpperCase(), invoice] as const] : [];
  }));
  for (const record of records) {
    if (record.kind === "invoice" && !invoices.has(record.reference.toUpperCase())) {
      invoices.set(record.reference.toUpperCase(), record);
    }
  }
  for (const [reference, invoice] of canonical) {
    const prior = invoices.get(reference);
    invoices.set(reference, {
      ...invoice, developer: prior?.developer, kind: "invoice", id: prior?.id ?? reference, email: prior?.email ?? "",
    });
  }
  const payments = new Map<string, BankPayment[]>();
  const certified = new Map<string, string>();
  for (const record of records) {
    if (record.kind === "payment") {
      const current = payments.get(record.reference) ?? [];
      current.push(record);
      payments.set(record.reference, current);
    }
    if (record.kind === "certificate") certified.set(record.reference, record.date);
  }
  return [...invoices.entries()].map(([reference, invoice]) => {
    const transactions = (payments.get(reference) ?? []).sort((a, b) => b.date.localeCompare(a.date));
    const masterInvoice = canonical.get(reference);
    const recorded = transactions.reduce((sum, item) => sum + BigInt(item.amount), BigInt(0));
    const received = masterInvoice ? BigInt(masterInvoice.received) : recorded;
    const unposted = masterInvoice ? transactions.filter(item => !posted.has(item.id))
      .reduce((sum, item) => sum + BigInt(item.amount), BigInt(0)) : BigInt(0);
    const expected = BigInt(invoice.expected);
    const customer = invoice.customer.trim().toLowerCase();
    const vendors = Object.entries(profiles).filter(([key]) => key !== "other");
    const profile = vendors.find(([key]) => key === invoice.developer) ??
      vendors.find(([, vendor]) => customer && [vendor.billTo, vendor.name].some(name => name.toLowerCase() === customer));
    const developerName = profile?.[1].name || invoice.customer || "Unspecified";
    return { ...invoice, developerName, reference, transactions, received, unposted, fromMaster: !!masterInvoice,
      balance: expected - received, certificateDate: certified.get(reference) };
  }).sort((a, b) => b.date.localeCompare(a.date) || a.reference.localeCompare(b.reference));
}

export type LedgerRow = ReturnType<typeof buildLedger>[number];

export function money(value: bigint) {
  return (value < BigInt(0) ? "−" : "") + "฿" + formatAmount(value < BigInt(0) ? -value : value);
}
