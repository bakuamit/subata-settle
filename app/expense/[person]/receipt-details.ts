export type ExpenseCurrency = "THB" | "INR" | "USD";

export type ReceiptDetails = {
  amount?: string;
  vendor?: string;
  date?: string;
  currency?: ExpenseCurrency;
  country?: string;
  purpose?: string;
  paymentMethod?: string;
};

const currencyPatterns = {
  THB: /฿|\bTHB\b|บาท|\bbaht\b/i,
  INR: /₹|\bINR\b|\bRs\.(?=\s*\d)|\bGSTIN\b/i,
  USD: /\bUSD\b|\bUS\s*\$|\bUS dollars?\b/i,
};

const totalLabels = [
  /\b(?:grand\s*total|(?:total\s*)?amount\s*(?:due|payable|paid)|total\s*(?:due|paid|payable)|net\s*(?:total|amount)|balance\s*due)\b|ยอดสุทธิ|ยอดรวมสุทธิ|รวมทั้งสิ้น|ยอดชำระ|कुल\s*(?:राशि|योग)/iu,
  /^\s*(?:total\b|ยอดรวม|รวมเงิน|รวม\s|कुल\s*[:：])/iu,
];
const nonTotal = /\b(?:sub\s*total|tax\s*total|total\s*(?:tax|savings|items?|qty|quantity|discount|before)|cash received|change|round\s*off|tendered)\b|ภาษีมูลค่าเพิ่ม|เงินทอน/iu;

function normalize(text: string) {
  return text.normalize("NFKC").replace(/[๐-๙०-९]/g, (digit) => String(digit.charCodeAt(0) - (digit >= "๐" ? 0x0e50 : 0x0966)));
}

function amountFromLine(line: string) {
  const tokens = line.match(/-?\d[\d,.]*/g) || [];
  if (tokens.length !== 1 || /[%/:]/.test(line.replace(/^\s*[:：]/, ""))) return;
  const token = tokens[0].replace(/[,.]$/, "");
  if (!/^\d+(?:\.\d{1,2})?$|^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$|^\d{1,2}(?:,\d{2})+,\d{3}(?:\.\d{1,2})?$/.test(token)) return;
  const value = Number(token.replaceAll(",", ""));
  if (Number.isFinite(value) && value > 0 && value < 100_000_000) return value.toFixed(2);
}

function readTotal(lines: string[]) {
  for (const label of totalLabels) {
    const amounts = new Set<string>();
    for (const [index, line] of lines.entries()) {
      const match = label.exec(line);
      if (!match || nonTotal.test(line)) continue;
      const rest = line.slice(match.index + match[0].length).replace(/^\s*[:：=]\s*/, "");
      const next = lines[index + 1] || "";
      const value = amountFromLine(rest) || (!/\d/.test(rest) && /^\s*(?:(?:[฿₹$]|THB|USD|INR)\s*)?\d[\d.,]*(?:\s*(?:บาท|THB|USD|INR))?\s*$/i.test(next) ? amountFromLine(next) : undefined);
      if (value) amounts.add(value);
    }
    if (amounts.size) return amounts.size === 1 ? [...amounts][0] : undefined;
  }
}

const datePattern = /\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})\b|\b(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})\b|\b(\d{1,2})[\s-]+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*[\s,-]+(\d{4}|\d{2})\b/i;
const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

function readDate(line: string, currency?: ExpenseCurrency) {
  const match = datePattern.exec(line);
  if (!match) return;
  let year = Number(match[1] || match[6] || match[9]);
  let month = Number(match[2] || match[5] || (months.indexOf(match[8]?.toLowerCase()) + 1));
  let day = Number(match[3] || match[4] || match[7]);
  if (match[4] && month > 12 && day <= 12) [day, month] = [month, day];
  else if (match[4] && day <= 12 && day !== month && currency !== "THB" && currency !== "INR") return;
  if (currency === "THB" && year >= 50 && year < 100) year += 2500;
  if (year >= 2400) year -= 543;
  if (year < 100) year += 2000;
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() === month - 1 && date.getUTCDate() === day) return date.toISOString().slice(0, 10);
}

function unique(values: (string | undefined)[]) {
  const hits = new Set(values.filter(Boolean));
  return hits.size === 1 ? [...hits][0] : undefined;
}

function readVendor(lines: string[]) {
  const heading = /^(?:receipt|tax invoice|invoice|bill(?: of supply)?|cash memo|original|customer copy|duplicate|simplified tax invoice|ใบเสร็จรับเงิน|ใบกำกับภาษี|रसीद)(?:\s|$|[:#])/iu;
  const other = /^(?:date|time|tel|phone|address|branch|table|order|cashier|gstin|tax id|customer|bill to|ship to|thank you|www\.)\b|^\d|@|https?:/i;
  const seller = /^(?:merchant(?:\s+name)?|vendor|seller)\s*[:：]\s*(.{3,100})$/i;
  const top = lines.slice(0, 8);
  return top.map((line) => seller.exec(line)?.[1]).find(Boolean) ||
    top.find((line) => line.length <= 85 && /\p{L}{2}/u.test(line) && !heading.test(line) && !other.test(line) && !datePattern.test(line) && !totalLabels.some((label) => label.test(line)) && !/^[-=*_ ]+$/.test(line));
}

export function parseReceipt(text: string): ReceiptDetails {
  const lines = normalize(text).split(/\r?\n/).map((line) => line.trim().replace(/\s+/g, " ")).filter(Boolean);
  const matches = (Object.keys(currencyPatterns) as ExpenseCurrency[]).filter((code) => currencyPatterns[code].test(lines.join("\n")));
  const currency = matches.length === 1 ? matches[0] : undefined;
  const dateLines = lines.filter((line) => !/\b(?:due|expiry|expires)\b|ครบกำหนด/i.test(line));
  const labeledDates = dateLines.filter((line) => /\bdate\b|วันที่|दिनांक/i.test(line));
  const date = unique((labeledDates.length ? labeledDates : dateLines.slice(0, 14)).map((line) => readDate(line, currency)));
  const purpose = lines.map((line) => /^(?:description|purpose|service)\s*[:：]\s*(.{3,120})$/i.exec(line)?.[1]).find(Boolean);
  const method = lines.find((line) => /^(?:payment\s*(?:method|mode)|mode of payment|paid (?:by|via))\b/i.test(line)) || "";
  const paymentMethod = /\b(?:visa|mastercard|(?:credit|debit)\s*card|card)\b/i.test(method) ? "Card"
    : /\bcash\b/i.test(method) ? "Cash" : /\bupi\b/i.test(method) ? "UPI"
    : /\b(?:bank )?transfer\b/i.test(method) ? "Bank transfer" : undefined;
  return {
    amount: readTotal(lines),
    vendor: readVendor(lines),
    date,
    currency,
    country: currency === "THB" ? "Thailand" : currency === "INR" ? "India" : undefined,
    purpose,
    paymentMethod,
  };
}
