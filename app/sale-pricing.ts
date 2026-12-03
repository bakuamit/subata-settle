export const cents = (value: string) => Math.round(Number(value) * 100);

export function instalmentDue(spa: number, percent: string, bookingCredit: number, transferDiscount: number) {
  return Math.round(spa * cents(percent) / 10000) - bookingCredit - transferDiscount;
}

export function fixedDiscount(asking: string, discount: string, mode: "fixed" | "percent") {
  if (mode === "fixed") return cents(discount);
  const price = cents(asking);
  const percent = cents(discount);
  if (!Number.isSafeInteger(price) || !Number.isSafeInteger(percent)) return 0;
  return Number((BigInt(price) * BigInt(percent) + BigInt(5000)) / BigInt(10000));
}

export function paymentSchedule(
  spa: number,
  rows: { percent: string; isTransfer?: boolean; applyBookingDifference?: boolean; paymentDifference?: string }[],
  booking: string,
  allocation: string,
  transferDiscount: string,
  bookingDifference = "",
) {
  const last = rows.findLastIndex(row => Boolean(row.percent));
  const complete = rows.reduce((sum, row) => sum + cents(row.percent), 0) === 10000;
  let apportioned = 0;
  let carry = 0;

  return rows.map((row, index) => {
    if (!row.percent) return { scheduled: 0, adjusted: 0, due: 0, carry };
    const portion = index === last && complete ? spa - apportioned : instalmentDue(spa, row.percent, 0, 0);
    apportioned += portion;
    const bookingCredit = (index === 0 && allocation === "Contract") || (row.isTransfer && allocation === "Transfer")
      ? cents(booking)
      : 0;
    const scheduled = portion - bookingCredit - (row.isTransfer ? cents(transferDiscount) : 0);
    const adjusted = scheduled + carry + (row.applyBookingDifference ? cents(bookingDifference) : 0);
    const due = Math.max(0, adjusted);
    carry = Math.min(0, adjusted) + cents(row.paymentDifference || "");
    return { scheduled, adjusted, due, carry };
  });
}
