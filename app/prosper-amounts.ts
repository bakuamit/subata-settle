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
  const [year, month, day] = date.split("-").map(Number);
  const late = day > 15;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return {
    start: date.slice(0, 7) + (late ? "-16" : "-01"),
    end: date.slice(0, 7) + "-" + (late ? lastDay : 15),
  };
}

