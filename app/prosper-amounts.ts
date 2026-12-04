import { calculateInvoice } from "./amounts";

export const prosperShare = 78;
export type ProsperAmountBasis = "owner-inclusive" | "owner-exclusive" | "revenue-before-split";

export function calculateProsperInvoice(amount: bigint | null, basis: ProsperAmountBasis) {
  const ownerAmount = amount !== null && basis === "revenue-before-split"
    ? (amount * BigInt(prosperShare) + BigInt(50)) / BigInt(100)
    : amount;
  return calculateInvoice([{
    amount: ownerAmount,
    basis: basis === "owner-exclusive" ? "exclusive" : "inclusive",
  }], 0);
}

export function prosperPeriod(date: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) return { start: "", end: "" };
  let year = Number(match[1]);
  let month = Number(match[2]);
  const day = Number(match[3]);

  // Transfers arriving on days 1-10 settle the prior month's second half (16-end).
  // Days 11-25 settle the current month's first half (1-15).
  // Days 26-31 settle the current month's second half (16-end).
  let secondHalf: boolean;
  if (day <= 10) {
    month -= 1;
    if (month < 1) {
      month = 12;
      year -= 1;
    }
    secondHalf = true;
  } else if (day <= 25) {
    secondHalf = false;
  } else {
    secondHalf = true;
  }

  const ym = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    start: ym + (secondHalf ? "-16" : "-01"),
    end: ym + "-" + (secondHalf ? String(lastDay).padStart(2, "0") : "15"),
  };
}

export function prosperInvoiceNumber(periodStart: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(periodStart);
  if (!match) return "";
  const secondHalf = Number(match[3]) > 15;
  return `INV-${match[1]}-${match[2]}${secondHalf ? "B-002" : "A-001"}`;
}
