const monthNumbers: Record<string, string> = {
  jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
  jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
};

export function formatInvoiceDate(iso: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!match) return "";
  const [, year, month, day] = match;
  return [day, month, year].join("-");
}

export function formatDateDMY(value: string) {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const iso = formatInvoiceDate(trimmed);
  if (iso) return iso;
  const slash = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(trimmed);
  if (slash) return [slash[1].padStart(2, "0"), slash[2].padStart(2, "0"), slash[3]].join("-");
  const named = /^(\d{1,2})[\s-]+([A-Za-z]{3})[A-Za-z]*[\s-]+(\d{4})$/.exec(trimmed);
  if (named) {
    const mm = monthNumbers[named[2].toLowerCase()];
    if (mm) return [named[1].padStart(2, "0"), mm, named[3]].join("-");
  }
  return trimmed;
}
