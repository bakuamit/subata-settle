export const cents = (value: string) => Math.round(Number(value) * 100);

export function instalmentDue(spa: number, percent: string, bookingCredit: number, transferDiscount: number) {
  return Math.round(spa * cents(percent) / 10000) - bookingCredit - transferDiscount;
}
