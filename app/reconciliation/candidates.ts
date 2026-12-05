import type { LedgerRow } from "../finance-model";
import type { EditableInvoice } from "../history-types";
import type { ExpenseEntry } from "../expense-sync";
import type { Candidate } from "./model";
import { dateISO } from "./model";

export function invoiceCandidates(ledger: LedgerRow[], history: EditableInvoice[] = []): Candidate[] {
  const byRef = new Map<string, EditableInvoice>();
  for (const item of history) {
    if (item.invoiceNo) byRef.set(item.invoiceNo.toUpperCase(), item);
  }
  return ledger.flatMap(invoice => {
    const withholding = Number(invoice.withholding);
    const amount = Number(invoice.expected) + withholding;
    if (!Number.isSafeInteger(amount) || amount <= 0) return [];
    const saved = byRef.get(invoice.reference.toUpperCase());
    const buyer = saved?.series === "sales" ? saved.details.client?.trim() : "";
    const name = buyer && !invoice.developerName.toLowerCase().includes(buyer.toLowerCase())
      ? `${invoice.developerName} (${buyer})`
      : invoice.developerName;
    const received = Number(invoice.received);
    return [{
      kind: "invoice", id: "invoice:" + invoice.reference, ref: invoice.reference,
      name, date: dateISO(invoice.date), amount, withholding,
      received: Number.isSafeInteger(received) && received > 0 ? received : undefined,
      certified: !!invoice.certificateDate, prosper: invoice.developer === "prosper" || /prosper/i.test(invoice.developerName),
      pdfUrl: saved?.pdfUrl || undefined,
      evidenceUrl: saved?.series === "prosper" ? saved.evidenceUrl || undefined : undefined,
      payments: invoice.transactions.map(p => ({
        date: dateISO(p.date), amount: Number(p.amount), reference: p.bankReference, evidenceUrl: p.evidenceUrl,
      })),
    }];
  });
}

export function expenseCandidates(expenses: ExpenseEntry[]): Candidate[] {
  return expenses.filter(x => x.currency === "THB" && Number.isFinite(x.amount) && x.amount > 0)
    .map(x => ({
      kind: "expense", id: `expense:${x.payer}:${x.rowNumber}`, ref: `${x.payer} expense row ${x.rowNumber}`,
      name: x.vendor || x.purpose, date: dateISO(x.date), amount: Math.round(x.amount * 100),
      withholding: 0, evidenceUrl: x.evidenceUrl,
    }));
}
