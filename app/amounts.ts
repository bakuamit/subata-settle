export const vatBasisLabels = {
  inclusive: "VAT inclusive (VAT already included)",
  exclusive: "VAT exclusive (add VAT)",
} as const;

export type VatBasis = keyof typeof vatBasisLabels;
export type WithholdingRate = 0 | 1 | 3 | 15;
export type PriceBasis = "developer" | "selling" | "adjusted" | "custom";
export const vatRate = 7;

const hundred = BigInt(100);
const vatDenominator = hundred + BigInt(vatRate);

function round(numerator: bigint, denominator: bigint) {
  return (numerator + denominator / BigInt(2)) / denominator;
}

export function parseAmount(amount: string) {
  const normalized = amount.trim().replace(/^(\d{1,3}(?:,\d{3})+)(?=\.|$)/, (digits) =>
    digits.replaceAll(",", ""),
  );
  const match = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(normalized);
  if (!match) return null;
  return BigInt(match[1]) * hundred + BigInt((match[2] ?? "").padEnd(2, "0"));
}

export function adjustedPrice(sellingPrice: bigint) {
  return round(sellingPrice * hundred, vatDenominator);
}

export function resolvePercentage(
  sellingPrice: bigint | null,
  customPrice: bigint | null,
  percentage: string,
  priceBasis: PriceBasis,
  vatBasis: VatBasis,
  sansiri: boolean,
) {
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(percentage.trim())) return null;
  const rate = parseAmount(percentage);
  if (rate === null || rate > BigInt(10000)) return null;

  const adjusted = sellingPrice === null ? null : adjustedPrice(sellingPrice);
  const sansiriDefault = sansiri && priceBasis === "developer";
  const useAdjusted = priceBasis === "adjusted" || (sansiriDefault && vatBasis === "exclusive");
  const basisPrice = priceBasis === "custom" ? customPrice : useAdjusted ? adjusted : sellingPrice;
  if (basisPrice === null || basisPrice <= BigInt(0)) return null;

  return {
    amount: round(basisPrice * rate, BigInt(10000)),
    shownBasis: sansiriDefault && adjusted !== null ? adjusted : basisPrice,
    shownBeforeVat: sansiriDefault || vatBasis === "exclusive",
  };
}

export function calculateInvoice(
  inputs: { amount: bigint | null; basis: VatBasis }[],
  withholdingRate: WithholdingRate,
  invoiceLevelVat = false,
) {
  let subtotal = BigInt(0);
  let vat = BigInt(0);
  let unroundedSubtotalNumerator = BigInt(0);

  const lines = inputs.map(({ amount: entered, basis }) => {
    if (entered === null) return null;

    const numerator = entered * (basis === "inclusive" ? hundred : vatDenominator);
    const base = round(numerator, vatDenominator);
    const tax = basis === "inclusive" ? entered - base : round(base * BigInt(vatRate), hundred);
    subtotal += base;
    vat += tax;
    unroundedSubtotalNumerator += numerator;
    return { entered, base, tax, gross: base + tax };
  });

  const gross = subtotal + vat;
  if (invoiceLevelVat) {
    subtotal = round(unroundedSubtotalNumerator, vatDenominator);
    vat = gross - subtotal;
  }
  // Round WHT once on the unrounded invoice basis, matching the Origin B808 sample.
  const withholding = round(
    unroundedSubtotalNumerator * BigInt(withholdingRate),
    vatDenominator * hundred,
  );
  return { lines, subtotal, vat, gross, withholding, net: gross - withholding };
}

export function formatAmount(satang: bigint) {
  const baht = (satang / hundred).toLocaleString("en-GB");
  return baht + "." + (satang % hundred).toString().padStart(2, "0");
}
