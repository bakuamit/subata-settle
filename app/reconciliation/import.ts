import { blankRow, dateISO, type Bank, type BankRow } from "./model";

function cleanAmount(value: string) {
  return value.trim().replace(/[฿,]/g, "").replace(/[๐-๙]/g, digit => String(digit.charCodeAt(0) - 3664)).replace(/^[-–—]$/, "");
}

const fields = {
  date: /^(transactiondate|date|valuedate|วันที่|วันที)$/,
  description: /^(transactiondescription|description|details|narrative|รายการ|รายละเอียด)$/,
  reference: /^(reference|ref|transactionreference|เลขที่อ้างอิง)$/,
  debit: /^(debit|debitthb|debitamount|withdrawal|withdrawals|withdrawalamount|moneyout|ถอน|ถอนเงิน|เดบิต)$/,
  credit: /^(credit|creditthb|creditamount|deposit|deposits|depositamount|moneyin|ฝาก|ฝากเงิน|เครดิต)$/,
  balance: /^(balance|runningbalance|balanceamount|balancethb|ยอดคงเหลือ|คงเหลือ)$/,
  amount: /^(amount|signedamount|transactionamount)$/,
};

export async function statementRows(file: File, bank: Bank, source: string): Promise<BankRow[]> {
  let matrix: string[][];
  if (/\.xlsx$/i.test(file.name)) {
    const { default: ExcelJS } = await import("exceljs");
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await file.arrayBuffer());
    const sheet = workbook.worksheets[0];
    matrix = [];
    sheet?.eachRow(row => matrix.push(Array.from({ length: row.cellCount }, (_, i) => {
      const cell = row.getCell(i + 1);
      if (cell.value instanceof Date) return cell.value.toISOString().slice(0, 10);
      return cell.text;
    })));
  } else {
    const { default: Papa } = await import("papaparse");
    const parsed = Papa.parse<string[]>(await file.text(), { skipEmptyLines: "greedy" });
    if (parsed.errors.some(error => error.type === "Quotes")) throw Error("CSV quotes are invalid. Check the original file.");
    matrix = parsed.data;
  }
  const header = matrix.findIndex(values => {
    const keys = values.map(value => value.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]/gu, ""));
    return keys.some(k => fields.date.test(k)) && keys.some(k => fields.debit.test(k) || fields.credit.test(k) || fields.amount.test(k));
  });
  if (header < 0) throw Error("Import needs Date and Debit/Credit or signed Amount headers. Use manual entry for this statement.");
  const keys = matrix[header].map(value => value.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]/gu, ""));
  return matrix.slice(header + 1).filter(values => values.some(value => value.trim())).map(values => {
    const get = (key: keyof typeof fields) => values[keys.findIndex(k => fields[key].test(k))]?.trim() ?? "";
    const date = dateISO(get("date"));
    const amount = cleanAmount(get("amount"));
    return {
      ...blankRow(bank, source), date, description: get("description") || (date ? "" : values.join(" ").slice(0, 240)),
      reference: get("reference"), debit: cleanAmount(get("debit")) || (amount.startsWith("-") ? amount.slice(1) : ""),
      credit: cleanAmount(get("credit")) || (!amount.startsWith("-") ? amount : ""), balance: cleanAmount(get("balance")),
      flagged: !date,
    };
  });
}

export function ocrRows(text: string, bank: Bank, source: string, confidence: number): BankRow[] {
  const result: BankRow[] = [];
  const datePattern = /^(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4})(?:\s+|$)/;
  const moneyPattern = /^(?:[+-]?[\d,]+\.\d{2}|[-–—])$/;
  for (const raw of text.replace(/[๐-๙]/g, digit => String(digit.charCodeAt(0) - 3664)).split("\n")) {
    const line = raw.trim();
    const date = datePattern.exec(line);
    if (!date) continue;
    const parts = line.slice(date[0].length).trim().split(/\s+/);
    const amounts: string[] = [];
    while (parts.length && amounts.length < 3 && moneyPattern.test(parts.at(-1))) amounts.unshift(cleanAmount(parts.pop()));
    const row = { ...blankRow(bank, source), date: dateISO(date[1]), description: parts.join(" ").slice(0, 240) };
    const splitColumns = amounts.length === 3;
    const signedColumn = amounts.length === 2 && /^[+-]/.test(amounts[0]);
    if (splitColumns) [row.debit, row.credit, row.balance] = amounts;
    else if (signedColumn) {
      if (amounts[0].startsWith("-")) row.debit = amounts[0].slice(1);
      else row.credit = amounts[0].slice(1);
      row.balance = amounts[1];
    } else row.description = line.slice(date[0].length, date[0].length + 240).trim();
    row.flagged = confidence < 65 || !(splitColumns || signedColumn) || !row.date || !row.debit && !row.credit;
    result.push(row);
  }
  return result;
}

export async function scanStatement(file: File, bank: Bank, source: string) {
  const { createWorker } = await import("tesseract.js");
  const assets = new URL("/receipt-ocr/v7/", window.location.origin);
  let rejectScan: (error: Error) => void;
  const stop = new Promise<never>((_, reject) => { rejectScan = reject; });
  const timeout = setTimeout(() => rejectScan(Error("Scan timed out. Try a smaller screenshot or enter rows manually.")), 45000);
  let finished = false;
  const work = (async () => {
    const worker = await createWorker(["eng", "tha"], 1, {
      workerPath: new URL("worker.min.js", assets).href,
      corePath: assets.href, langPath: assets.href, workerBlobURL: false, errorHandler: rejectScan,
    });
    try {
      if (finished) return [];
      const { data } = await Promise.race([worker.recognize(file), stop]);
      return ocrRows(data.text, bank, source, data.confidence);
    } finally {
      void worker.terminate();
    }
  })();
  try {
    return await Promise.race([work, stop]);
  } finally {
    clearTimeout(timeout);
    finished = true;
  }
}
