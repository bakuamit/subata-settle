import { blankRow, dateISO, rowProblem, type Bank, type BankRow } from "./model";

function cleanAmount(value: string) {
  return value.trim().replace(/[฿,]/g, "").replace(/[๐-๙]/g, digit => String(digit.charCodeAt(0) - 3664)).replace(/^[-–—]$/, "");
}

const fields = {
  date: /^(effectdate|transdate|transactiondate|statementdate|postingdate|date|valuedate|วันที่|วันที)$/,
  description: /^(transactiondescription|description|details|particulars|narrative|รายการ|รายละเอียด)$/,
  extraDesc: /^(yourreference|remarks|remark|memo|note)$/,
  reference: /^(ourreference|bankreference|reference|ref|transactionreference|chequenumber|channel|เลขที่อ้างอิง|ช่องทาง)$/,
  debit: /^(debit|debitthb|debitamount|withdrawal|withdrawals|withdrawalthb|withdrawalamount|moneyout|ถอน|ถอนเงิน|เดบิต)$/,
  credit: /^(credit|creditthb|creditamount|deposit|deposits|depositthb|depositamount|moneyin|ฝาก|ฝากเงิน|เครดิต)$/,
  balance: /^(ledgerbalance|ledgerbalancethb|balance|runningbalance|balanceamount|balancethb|endingbalance|ยอดคงเหลือ|คงเหลือ)$/,
  amount: /^(amount|signedamount|transactionamount)$/,
};

const footerMarker = /^(total|totals|total\s+in\b|notes?:?|รวม|ยอดรวม)/i;

export async function statementRows(file: File, bank: Bank, source: string, month?: string): Promise<ScanResult> {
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
  const uobRecordCol = keys[0] === "d1";
  const findCol = (pattern: RegExp) => keys.findIndex(k => pattern.test(k));
  const dateIdx = [
    findCol(/^effectdate$/),
    findCol(/^(date|transactiondate|statementdate|postingdate)$/),
    findCol(/^valuedate$/),
    findCol(/^transdate$/),
    findCol(fields.date),
  ].find(i => i >= 0) ?? -1;
  const extraDescIdxs = keys.map((k, i) => fields.extraDesc.test(k) ? i : -1).filter(i => i >= 0);
  const refIdx = [
    findCol(/^(ourreference|bankreference|transactionreference|reference|ref|เลขที่อ้างอิง)$/),
    findCol(/^channel$/),
    findCol(fields.reference),
  ].find(i => i >= 0) ?? -1;

  const rows: BankRow[] = [];
  for (const values of matrix.slice(header + 1)) {
    if (!values.some(value => value.trim())) continue;
    const firstCell = (values[0] ?? "").trim();
    if (uobRecordCol) {
      if (/^T$/i.test(firstCell)) break;
      if (!/^D2$/i.test(firstCell)) continue;
    }
    const get = (key: keyof typeof fields) => values[keys.findIndex(k => fields[key].test(k))]?.trim() ?? "";
    const rawDate = dateIdx >= 0 ? (values[dateIdx] ?? "").trim() : get("date");
    const date = dateISO(rawDate);
    const nonEmptyText = values.map(v => v.trim()).filter(Boolean);
    if (!date && nonEmptyText.some(cell => footerMarker.test(cell))) break;

    const amount = cleanAmount(get("amount"));
    const debit = clearZeroAmount(cleanAmount(get("debit")) || (amount.startsWith("-") ? amount.slice(1) : ""));
    const credit = clearZeroAmount(cleanAmount(get("credit")) || (!amount.startsWith("-") ? amount : ""));
    const balance = cleanAmount(get("balance"));
    if (!date && !debit && !credit) continue;

    const baseDesc = get("description");
    const extras = extraDescIdxs.map(i => (values[i] ?? "").trim()).filter(Boolean);
    const description = ([baseDesc, ...extras].filter(Boolean).join(" · ") || (date ? "" : values.join(" "))).slice(0, 240);
    const reference = (refIdx >= 0 ? (values[refIdx] ?? "").trim() : get("reference")).slice(0, 180);

    rows.push({
      ...blankRow(bank, source),
      date,
      description,
      reference,
      debit,
      credit,
      balance,
      flagged: !date || (!debit && !credit),
    });
  }
  const ordered = isDescendingOrder(rows) ? rows.reverse() : rows;
  const filtered = filterByMonth(ordered, month);
  return {
    ...filtered,
    rows: filtered.rows.map(row => (month && !rowProblem(row, month)) ? { ...row, reviewed: true } : row),
  };
}

export type OcrWord = { text: string; x0: number; y0: number; x1: number; y1: number };
export type ScanResult = { rows: BankRow[]; skippedOutsideMonth: number; outsideMonthOnly: boolean };

type ColBox = { x0: number; x1: number; label: string };
type VisualLine = { y0: number; y1: number; cy: number; words: OcrWord[] };

const headerKeywords = {
  debit: /^(debit|debitthb|withdrawal|withdrawals|withdrawalthb|moneyout|ถอน|ถอนเงิน|เดบิต)$/,
  credit: /^(credit|creditthb|deposit|deposits|depositthb|moneyin|ฝาก|ฝากเงิน|เครดิต)$/,
  balance: /^(balance|balancethb|runningbalance|ledgerbalance|ledgerbalancethb|คงเหลือ|ยอดคงเหลือ)$/,
  description: /^(description|details|particulars|narrative|รายการ|รายละเอียด)$/,
  channel: /^(channel|branch|ช่องทาง)$/,
  advice: /^(advice|action|actions|receipt|slip)$/,
  date: /^(date|trans|transdate|effect|effectdate|statement|statementdate|transactiondate|valuedate|วันที่)$/,
};

const moneyTokenPattern = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)\.\d{2}$/;
const unitTokenPattern = /^\(?(thb|baht|฿)\)?$/i;
const refTokenPattern = /^(?=.*[A-Z])(?=.*\d)[A-Z0-9]{9,}$/;

function normalizeHeaderKey(text: string) {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function normalizeThaiDigits(text: string) {
  return text.replace(/[๐-๙]/g, digit => String(digit.charCodeAt(0) - 3664));
}

function parseMoneyToken(text: string): string {
  const cleaned = normalizeThaiDigits(text).trim().replace(/^(?:THB|฿)\s*/i, "").replace(/\s*(?:THB|฿)$/i, "");
  return moneyTokenPattern.test(cleaned) ? cleanAmount(cleaned) : "";
}

function groupVisualLines(words: OcrWord[]): VisualLine[] {
  const valid = words.filter(w => w.text.trim() && w.x1 > w.x0 && w.y1 > w.y0);
  if (!valid.length) return [];
  const sorted = [...valid].sort((a, b) => ((a.y0 + a.y1) / 2) - ((b.y0 + b.y1) / 2) || a.x0 - b.x0);
  const lines: VisualLine[] = [];
  for (const w of sorted) {
    const cy = (w.y0 + w.y1) / 2;
    const h = w.y1 - w.y0;
    const last = lines.at(-1);
    if (last) {
      const lastH = last.y1 - last.y0;
      const tol = Math.max(10, Math.min(h, lastH) * 0.72);
      if (Math.abs(cy - last.cy) <= tol) {
        last.words.push(w);
        last.y0 = Math.min(last.y0, w.y0);
        last.y1 = Math.max(last.y1, w.y1);
        last.cy = (last.y0 + last.y1) / 2;
        continue;
      }
    }
    lines.push({ y0: w.y0, y1: w.y1, cy, words: [w] });
  }
  for (const line of lines) line.words.sort((a, b) => a.x0 - b.x0);
  return lines;
}

type TableColumns = {
  headerBottom: number;
  debit?: ColBox;
  credit?: ColBox;
  balance?: ColBox;
  description?: ColBox;
  channel?: ColBox;
  advice?: ColBox;
  dateCols: ColBox[];
};

function detectTableColumns(lines: VisualLine[]): TableColumns | null {
  if (!lines.length) return null;
  const heights = lines.map(l => l.y1 - l.y0).sort((a, b) => a - b);
  const medianH = heights[Math.floor(heights.length / 2)] || 24;

  let best: { cols: TableColumns; score: number } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const candidates: VisualLine[][] = [[lines[i]]];
    if (i + 1 < lines.length && lines[i + 1].y0 - lines[i].y1 <= medianH * 2.5) {
      candidates.push([lines[i], lines[i + 1]]);
    }
    for (const band of candidates) {
      const bandWords = band.flatMap(l => l.words);
      // Reject slash-separated prose headings such as "Date / detail / debit / credit / balance"
      if (bandWords.some(w => w.text.trim() === "/")) continue;
      // Reject summary/footer lines like "Total Deposits (THB) Total Withdrawals (THB)"
      if (bandWords.some(w => /^totals?$/i.test(w.text.trim()))) continue;
      // Reject filter pills such as "Withdrawal and Deposit 01/11/2026 - 30/11/2026"
      if (bandWords.some(w => dateISO(w.text.trim()))) continue;

      let debit: ColBox | undefined;
      let credit: ColBox | undefined;
      let balance: ColBox | undefined;
      let description: ColBox | undefined;
      let channel: ColBox | undefined;
      let advice: ColBox | undefined;
      const dateCols: ColBox[] = [];

      const findUnitRight = (word: OcrWord) => {
        const right = bandWords.find(other =>
          other !== word &&
          unitTokenPattern.test(other.text.trim()) &&
          other.x0 >= word.x1 - 10 &&
          other.x0 <= word.x1 + medianH * 6 &&
          Math.abs((other.y0 + other.y1) / 2 - (word.y0 + word.y1) / 2) <= medianH * 2.5
        );
        return right ? Math.max(word.x1, right.x1) : word.x1;
      };

      for (const w of bandWords) {
        const key = normalizeHeaderKey(w.text);
        if (!key) continue;
        if (!debit && headerKeywords.debit.test(key)) debit = { x0: w.x0, x1: findUnitRight(w), label: w.text };
        else if (!credit && headerKeywords.credit.test(key)) credit = { x0: w.x0, x1: findUnitRight(w), label: w.text };
        else if (!balance && headerKeywords.balance.test(key)) balance = { x0: w.x0, x1: findUnitRight(w), label: w.text };
        else if (!description && headerKeywords.description.test(key)) description = { x0: w.x0, x1: w.x1, label: w.text };
        else if (!channel && headerKeywords.channel.test(key)) channel = { x0: w.x0, x1: w.x1, label: w.text };
        else if (!advice && headerKeywords.advice.test(key)) advice = { x0: w.x0, x1: w.x1, label: w.text };
        else if (headerKeywords.date.test(key)) dateCols.push({ x0: w.x0, x1: w.x1, label: w.text });
      }

      const numCols = [debit, credit, balance].filter((c): c is ColBox => Boolean(c)).sort((a, b) => a.x1 - b.x1);
      if (numCols.length < 2) continue;
      if (!debit && !credit) continue;
      const wellSeparated = numCols.every((col, idx) => idx === 0 || (col.x0 - numCols[idx - 1].x1 >= -medianH * 0.5 && col.x1 - numCols[idx - 1].x1 >= medianH * 2));
      if (!wellSeparated) continue;

      // Reject phrase like "Withdrawal and Deposit" where "and" sits between debit & credit
      if (debit && credit) {
        const minX = Math.min(debit.x1, credit.x1);
        const maxX = Math.max(debit.x0, credit.x0);
        if (bandWords.some(w => /^and$/i.test(w.text.trim()) && w.x0 >= minX - 10 && w.x1 <= maxX + 10)) continue;
      }

      // Merge stacked "Ledger" + "Balance" if "Ledger" sits immediately left of "Balance"
      if (balance) {
        const ledger = bandWords.find(w => /^ledger$/i.test(normalizeHeaderKey(w.text)) && w.x1 <= balance!.x0 + 25 && balance!.x0 - w.x1 <= medianH * 3);
        if (ledger) balance = { ...balance, x0: Math.min(balance.x0, ledger.x0) };
      }

      const score =
        (balance ? 3 : 0) +
        (debit ? 2 : 0) +
        (credit ? 2 : 0) +
        (description ? 2 : 0) +
        (dateCols.length ? 1 : 0) +
        (channel || advice ? 1 : 0);

      if (!best || score > best.score) {
        best = {
          score,
          cols: {
            headerBottom: Math.max(...band.map(l => l.y1)),
            debit, credit, balance, description, channel, advice, dateCols,
          },
        };
      }
    }
  }
  return best?.cols ?? null;
}

type DateHit = { iso: string; x0: number; x1: number };

function extractLineDates(words: OcrWord[], maxX: number): DateHit[] {
  const zone = words.filter(w => w.x0 < maxX);
  const hits: DateHit[] = [];
  for (let i = 0; i < zone.length; i++) {
    // Try 3-word date first ("30 Nov 2026"), then 2-word ("22 0ct2026"), then 1-word ("06/11/2026", "220ct2026")
    let matched = false;
    for (const span of [3, 2, 1]) {
      if (i + span > zone.length) continue;
      const slice = zone.slice(i, i + span);
      // Do not bridge huge horizontal gaps across separate columns
      let gapTooWide = false;
      for (let k = 1; k < slice.length; k++) {
        const prevH = slice[k - 1].y1 - slice[k - 1].y0;
        if (slice[k].x0 - slice[k - 1].x1 > Math.max(45, prevH * 2.5)) {
          gapTooWide = true;
          break;
        }
      }
      if (gapTooWide) continue;
      const candidate = slice.map(w => w.text.trim()).join(" ");
      const iso = dateISO(candidate);
      if (iso) {
        hits.push({ iso, x0: slice[0].x0, x1: slice[slice.length - 1].x1 });
        i += span - 1;
        matched = true;
        break;
      }
    }
    if (matched) continue;
  }
  return hits;
}

function isDescendingOrder(rows: BankRow[]): boolean {
  if (rows.length < 2) return false;
  let ascMatches = 0;
  let descMatches = 0;
  for (let i = 0; i < rows.length - 1; i++) {
    const balA = centsOf(rows[i].balance);
    const balB = centsOf(rows[i + 1].balance);
    const netA = (centsOf(rows[i].credit) ?? 0) - (centsOf(rows[i].debit) ?? 0);
    const netB = (centsOf(rows[i + 1].credit) ?? 0) - (centsOf(rows[i + 1].debit) ?? 0);
    if (balA !== null && balB !== null) {
      if (balA + netB === balB) ascMatches++;
      if (balB + netA === balA) descMatches++;
    }
  }
  if (descMatches !== ascMatches) return descMatches > ascMatches;
  const dated = rows.filter(r => r.date);
  return dated.length >= 2 && dated[0].date > dated[dated.length - 1].date;
}

function centsOf(value: string): number | null {
  if (!value.trim()) return null;
  const cleaned = value.trim().replace(/,/g, "");
  if (!/^-?\d{1,12}(\.\d{1,2})?$/.test(cleaned)) return null;
  return Math.round(Number(cleaned) * 100);
}

function clearZeroAmount(value: string) {
  const c = centsOf(value);
  return c === 0 ? "" : value;
}

export function ocrWords(words: OcrWord[], bank: Bank, source: string, confidence: number): BankRow[] {
  const normalizedWords = words.map(w => ({ ...w, text: normalizeThaiDigits(w.text) }));
  const lines = groupVisualLines(normalizedWords);
  const cols = detectTableColumns(lines);
  if (!cols) return [];

  const numCols: { kind: "debit" | "credit" | "balance"; box: ColBox }[] = [];
  if (cols.debit) numCols.push({ kind: "debit", box: cols.debit });
  if (cols.credit) numCols.push({ kind: "credit", box: cols.credit });
  if (cols.balance) numCols.push({ kind: "balance", box: cols.balance });
  numCols.sort((a, b) => a.box.x1 - b.box.x1);

  const firstNumX0 = Math.min(...numCols.map(c => c.box.x0));
  const trailingBox = cols.channel ?? cols.advice;
  const maxNumX = trailingBox ? trailingBox.x0 - 10 : Infinity;
  const dateMaxX = cols.description ? cols.description.x0 - 15 : firstNumX0 - 15;
  const descLeft = cols.description ? cols.description.x0 - 25 : 0;
  const descRight = firstNumX0 - 20;

  // Find footer boundary (Total / Transaction Date Range) below header
  let footerTop = Infinity;
  for (const line of lines) {
    if (line.y0 <= cols.headerBottom) continue;
    const lineText = line.words.map(w => w.text).join(" ");
    const hasFooterWord = line.words.some(w => /^(total|totals|summary|รวม|ยอดรวม)$/i.test(w.text.trim())) ||
      /\b(transaction\s+date\s+range|from\s+date)\b/i.test(lineText);
    if (hasFooterWord && extractLineDates(line.words, dateMaxX).length === 0) {
      footerTop = line.y0;
      break;
    }
  }

  // Locate transaction anchor lines (lines with >=1 money amount in the numeric columns AND >=1 valid date)
  type Anchor = {
    line: VisualLine;
    dates: DateHit[];
    amounts: { kind: "debit" | "credit" | "balance"; value: string }[];
  };
  const anchors: Anchor[] = [];
  for (const line of lines) {
    if (line.cy <= cols.headerBottom || line.cy >= footerTop) continue;
    const dates = extractLineDates(line.words, dateMaxX);
    if (!dates.length) continue;

    const amounts: { kind: "debit" | "credit" | "balance"; value: string }[] = [];
    for (const w of line.words) {
      if (w.x1 < firstNumX0 - 140 || w.x0 > maxNumX) continue;
      const val = parseMoneyToken(w.text);
      if (!val) continue;
      // Assign to nearest numeric column by right edge (banking tables right-align amounts)
      let best = numCols[0];
      let bestDist = Math.abs(w.x1 - best.box.x1);
      for (const col of numCols.slice(1)) {
        const dist = Math.abs(w.x1 - col.box.x1);
        if (dist < bestDist) {
          best = col;
          bestDist = dist;
        }
      }
      if (!amounts.some(a => a.kind === best.kind)) {
        amounts.push({ kind: best.kind, value: val });
      }
    }
    if (!amounts.some(a => a.kind === "debit" || a.kind === "credit")) continue;
    anchors.push({ line, dates, amounts });
  }

  if (!anchors.length) return [];

  // When a table has 2 date columns (e.g. Trans Date + Effect Date on BBL), pick the cleaner date column
  const dateCenters = anchors.flatMap(a => a.dates.map(d => (d.x0 + d.x1) / 2)).sort((a, b) => a - b);
  let preferredDateBand: "right" | "left" = "left";
  if (dateCenters.length >= 2) {
    const splitX = (dateCenters[0] + dateCenters[dateCenters.length - 1]) / 2;
    const hasTwoColumns = dateCenters[dateCenters.length - 1] - dateCenters[0] > 120;
    if (hasTwoColumns) {
      const leftCount = anchors.filter(a => a.dates.some(d => (d.x0 + d.x1) / 2 < splitX)).length;
      const rightCount = anchors.filter(a => a.dates.some(d => (d.x0 + d.x1) / 2 >= splitX)).length;
      if (rightCount > leftCount) preferredDateBand = "right";
    }
  }

  const rows: BankRow[] = [];
  for (let i = 0; i < anchors.length; i++) {
    const anchor = anchors[i];
    const bandTop = i === 0 ? cols.headerBottom : (anchors[i - 1].line.cy + anchor.line.cy) / 2;
    const bandBottom = i === anchors.length - 1 ? footerTop : (anchor.line.cy + anchors[i + 1].line.cy) / 2;

    const chosenDate = preferredDateBand === "right" ? anchor.dates[anchor.dates.length - 1] : anchor.dates[0];
    const debitRaw = anchor.amounts.find(a => a.kind === "debit")?.value ?? "";
    const creditRaw = anchor.amounts.find(a => a.kind === "credit")?.value ?? "";
    const balanceRaw = anchor.amounts.find(a => a.kind === "balance")?.value ?? "";

    const debit = clearZeroAmount(debitRaw);
    const credit = clearZeroAmount(creditRaw);

    // Collect multi-line description words in this row's vertical band
    const effectiveDescLeft = cols.description ? descLeft : Math.max(...anchor.dates.map(d => d.x1)) + 15;
    const descWords = normalizedWords.filter(w => {
      const cy = (w.y0 + w.y1) / 2;
      const cx = (w.x0 + w.x1) / 2;
      return cy > bandTop && cy < bandBottom && cx >= effectiveDescLeft && cx <= descRight && w.text.trim().length > 0;
    });
    const descSubLines = groupVisualLines(descWords).map(l => l.words.map(w => w.text.trim()).join(" ").trim()).filter(Boolean);

    let reference = "";
    const descParts: string[] = [];
    for (const part of descSubLines) {
      if (!reference && refTokenPattern.test(part)) reference = part;
      else descParts.push(part);
    }

    if (!reference && cols.channel) {
      const chanWords = anchor.line.words.filter(w => w.x0 >= cols.channel!.x0 - 30 && w.x1 <= cols.channel!.x1 + 40);
      reference = chanWords.map(w => w.text.trim()).join(" ").slice(0, 180);
    }

    const description = (descParts.join(" · ") || reference).slice(0, 240);
    const row: BankRow = {
      ...blankRow(bank, source),
      date: chosenDate.iso,
      description,
      reference: reference.slice(0, 180),
      debit,
      credit,
      balance: balanceRaw,
      flagged: confidence < 55 || !chosenDate.iso || (!debit && !credit),
    };
    rows.push(row);
  }

  return isDescendingOrder(rows) ? rows.reverse() : rows;
}

export function ocrRows(text: string, bank: Bank, source: string, confidence: number): BankRow[] {
  const result: BankRow[] = [];
  const datePattern = /^(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|\d{1,2}\s*[A-Za-z05ก-ฮ.]{2,9}\s*\d{2,4})(?:\s+|$)/;
  const moneyPattern = /^(?:[+-]?[\d,]+\.\d{2}|[-–—])$/;
  for (const raw of normalizeThaiDigits(text).split("\n")) {
    const line = raw.trim();
    const date = datePattern.exec(line);
    if (!date) continue;
    const iso = dateISO(date[1]);
    if (!iso) continue;
    const parts = line.slice(date[0].length).trim().split(/\s+/);
    const amounts: string[] = [];
    while (parts.length && amounts.length < 3 && moneyPattern.test(parts.at(-1)!)) amounts.unshift(cleanAmount(parts.pop()!));
    const row = { ...blankRow(bank, source), date: iso, description: parts.join(" ").slice(0, 240) };
    const splitColumns = amounts.length === 3;
    const signedColumn = amounts.length === 2 && /^[+-]/.test(amounts[0]);
    if (splitColumns) {
      row.debit = clearZeroAmount(amounts[0]);
      row.credit = clearZeroAmount(amounts[1]);
      row.balance = amounts[2];
    } else if (signedColumn) {
      if (amounts[0].startsWith("-")) row.debit = clearZeroAmount(amounts[0].slice(1));
      else row.credit = clearZeroAmount(amounts[0].slice(1));
      row.balance = amounts[1];
    } else row.description = line.slice(date[0].length, date[0].length + 240).trim();
    row.flagged = confidence < 65 || !(splitColumns || signedColumn) || !row.date || !row.debit && !row.credit;
    result.push(row);
  }
  return isDescendingOrder(result) ? result.reverse() : result;
}

async function prepareImageForOcr(file: File): Promise<Blob | File> {
  if (typeof document === "undefined" || typeof createImageBitmap === "undefined") return file;
  try {
    const bitmap = await createImageBitmap(file);
    try {
      const { width, height } = bitmap;
      const scale = Math.min(3, Math.max(1, Math.min(3200 / Math.max(width, height), 2800 / width)));
      if (scale <= 1.15) return file;
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) return file;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      // Grayscale + gentle contrast boost so small bank UI fonts read crisply in Tesseract
      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const d = imgData.data;
      let min = 255, max = 0;
      for (let i = 0; i < d.length; i += 4) {
        const g = (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
        if (g < min) min = g;
        if (g > max) max = g;
        d[i] = d[i + 1] = d[i + 2] = g;
      }
      const span = max - min;
      if (span > 20 && (min > 8 || max < 247)) {
        for (let i = 0; i < d.length; i += 4) {
          const v = Math.max(0, Math.min(255, Math.round(((d[i] - min) * 255) / span)));
          d[i] = d[i + 1] = d[i + 2] = v;
        }
      }
      ctx.putImageData(imgData, 0, 0);
      const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/png"));
      return blob ?? file;
    } finally {
      bitmap.close();
    }
  } catch {
    return file;
  }
}

function collectWords(data: { blocks?: { paragraphs?: { lines?: { words?: { text: string; bbox: { x0: number; y0: number; x1: number; y1: number } }[] }[] }[] }[] | null }): OcrWord[] {
  const words: OcrWord[] = [];
  for (const block of data.blocks ?? []) {
    for (const para of block.paragraphs ?? []) {
      for (const line of para.lines ?? []) {
        for (const w of line.words ?? []) {
          words.push({ text: w.text, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 });
        }
      }
    }
  }
  return words;
}

function filterByMonth(rows: BankRow[], month?: string): ScanResult {
  if (!month || !rows.length) return { rows, skippedOutsideMonth: 0, outsideMonthOnly: false };
  const inMonth = rows.filter(r => r.date.startsWith(month + "-"));
  if (inMonth.length) {
    return { rows: inMonth, skippedOutsideMonth: rows.length - inMonth.length, outsideMonthOnly: false };
  }
  return { rows, skippedOutsideMonth: 0, outsideMonthOnly: true };
}

export async function scanStatement(file: File, bank: Bank, source: string, month?: string): Promise<ScanResult> {
  const { createWorker } = await import("tesseract.js");
  const assets = new URL("/receipt-ocr/v7/", window.location.origin);
  let rejectScan: (error: Error) => void;
  const stop = new Promise<never>((_, reject) => { rejectScan = reject; });
  const timeout = setTimeout(() => rejectScan(Error("Scan timed out. Try a smaller screenshot or enter rows manually.")), 60000);
  let finished = false;
  const prepared = await prepareImageForOcr(file);

  async function runOcr(langs: string | string[]) {
    const worker = await createWorker(langs, 1, {
      workerPath: new URL("worker.min.js", assets).href,
      corePath: assets.href, langPath: assets.href, workerBlobURL: false, errorHandler: rejectScan,
    });
    try {
      if (finished) return [];
      const { data } = await Promise.race([worker.recognize(prepared, {}, { blocks: true }), stop]);
      const words = collectWords(data);
      const fromTable = ocrWords(words, bank, source, data.confidence);
      if (fromTable.length) return fromTable;
      return ocrRows(data.text, bank, source, data.confidence);
    } finally {
      void worker.terminate();
    }
  }

  const work = (async () => {
    // Run clean English OCR first (avoids Thai character hallucination on English UOB/BBL screens)
    const engRows = await runOcr("eng");
    if (engRows.length || finished) return filterByMonth(engRows, month);
    // Fallback to English + Thai for Thai-language bank screenshots
    const thaiRows = await runOcr(["eng", "tha"]);
    return filterByMonth(thaiRows, month);
  })();

  try {
    return await Promise.race([work, stop]);
  } finally {
    clearTimeout(timeout);
    finished = true;
  }
}
