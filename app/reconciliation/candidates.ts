import type { LedgerRow } from "../finance-model";
import type { ExpenseEntry } from "../expense-sync";
import type { Candidate } from "./model";
import { dateISO } from "./model";

export function invoiceCandidates(ledger: LedgerRow[]): Candidate[] {
  return ledger.flatMap(invoice => {
    const withholding = Number(invoice.withholding);
    const amount = Number(invoice.expected) + withholding;
    if (!Number.isSafeInteger(amount) || amount <= 0) return [];
    return [{
      kind: "invoice", id: "invoice:" + invoice.reference, ref: invoice.reference,
      name: invoice.developerName, date: dateISO(invoice.date), amount, withholding,
      certified: !!invoice.certificateDate, prosper: invoice.developer === "prosper" || /prosper/i.test(invoice.developerName),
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
