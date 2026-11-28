// In the Sales Master spreadsheet, add this as a bound Apps Script.
// Enable the Advanced Google Sheets service and set the script property SETTLE_SECRET.
// Deploy as a web app executing as the owner with access set to Anyone.
// The configured secret is required on every write. Store its /exec URL and the same
// secret in the Vercel Production environment as SETTLE_SHEETS_URL and SETTLE_SHEETS_SECRET.
const SETTLE_MASTER = "1j_-TGhxNVz0RcGQngkIW_j2F96hRLMAZHqMu8_dtrmg";

function doPost(e) {
  try {
    const { secret, payload } = JSON.parse(e.postData.contents);
    const configured = PropertiesService.getScriptProperties().getProperty("SETTLE_SECRET");
    if (!configured || secret !== configured) return settleResponse({ error: "Unauthorized." });
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(8000)) return settleResponse({ error: "The register is busy. Please retry." });
    try {
      const master = SpreadsheetApp.openById(SETTLE_MASTER);
      if (payload.action === "taxSummary") {
        const invoices = master.getSheetByName("Invoice Register").getDataRange().getValues().slice(1);
        const collections = master.getSheetByName("Collections Log").getDataRange().getValues().slice(1);
        const iso = v => v instanceof Date ? Utilities.formatDate(v, "Asia/Bangkok", "yyyy-MM-dd") : String(v || "");
        const satang = v => v === "" || v == null || !Number.isFinite(Number(v)) ? null : String(Math.round(Number(v) * 100));
        return settleResponse({ taxData: {
          invoices: invoices.filter(r => r[0]).map(r => {
            let receivedOn = "";
            if (r[2] === "prosper") { try { receivedOn = JSON.parse(r[20]).receivedOn || ""; } catch (_) {} }
            return { ref: String(r[0]), sale: String(r[7] || ""), customer: String(r[6]), vat: satang(r[12]), wht: satang(r[14]), net: satang(r[15]), received: satang(r[16]), receivedOn };
          }),
          payments: collections.filter(r => r[0]).map(r => ({ id: String(r[0]), sale: String(r[1]), date: iso(r[2]), amount: satang(r[3]), currency: String(r[4]), note: String(r[7] || "") }))
        } });
      }
      if (payload.action === "ledger") return settleResponse(settleLedger(master));
      if (payload.action === "issue") return settleResponse(settleIssue(master, payload.invoice));
      if (payload.action === "receipt") return settleResponse(settleReceipt(master, payload.receipt));
      if (payload.action === "invoiceHistory") return settleResponse(settleInvoiceHistory(master, payload.records));
      return settleResponse({ error: "Unknown operation." });
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    console.error(error.message);
    return settleResponse({ error: "The sales master could not save the record. Check the setup or retry." });
  }
}

function settleResponse(result) {
  return ContentService.createTextOutput(JSON.stringify(result)).setMimeType(ContentService.MimeType.JSON);
}

function settleIssue(master, invoice) {
  const isProsper = invoice.series === "prosper";
  const date = isProsper ? invoice.periodStart : invoice.date;
  if (!settleValidDate(date) || !settleValidDate(invoice.date) || !invoice.requestId || !invoice.customer ||
      !["sales", "prosper"].includes(invoice.series) || !settleValidAmount(invoice.gross) || !invoice.gross ||
      ![invoice.base, invoice.vat, invoice.wht, invoice.net].every(settleValidAmount) ||
      !settleClose(invoice.base + invoice.vat, invoice.gross) ||
      !settleClose(invoice.gross - invoice.wht, invoice.net) ||
      (isProsper && (!settleValidDate(invoice.periodEnd) || date > invoice.periodEnd ||
        JSON.parse(invoice.snapshot).confirmed !== true))) {
    return { error: "Check the invoice date, customer and amounts." };
  }
  if (!isProsper && (!invoice.buyer || !invoice.project || !invoice.unit ||
      ![invoice.commission, invoice.bonus].every(settleValidAmount) ||
      !settleClose(invoice.commission + invoice.bonus, invoice.gross))) {
    return { error: "Enter the buyer, project and unit before saving." };
  }
  const register = master.getSheetByName("Invoice Register");
  const records = register.getDataRange().getValues().slice(1);
  const prior = records.find(row => row[1] === invoice.requestId);
  if (prior) {
    return prior[20] === invoice.snapshot ? { invoiceNo: prior[0] }
      : { error: "This draft was already saved with different details." };
  }
  if (isProsper && records.some(row => row[2] === "prosper" && row[18] === date && row[19] === invoice.periodEnd)) {
    return { error: "This Prosper billing period already has an invoice." };
  }
  const month = date.slice(0, 7);
  const sameMonth = records.filter(row => row[2] === invoice.series && row[3] === month);
  const sequence = Math.max(0, ...sameMonth.map(row => Number(row[4]) || 0)) + 1;
  const half = isProsper ? (Number(date.slice(8, 10)) > 15 ? "B" : "A") : "";
  const invoiceNo = "INV-" + month + half + String(sequence).padStart(3, "0");
  const requests = [];
  let saleRef = "";
  if (!isProsper) {
    const sales = master.getSheetByName("Client Sales");
    const data = sales.getDataRange().getValues().slice(2);
    const normalize = value => String(value).trim().toLowerCase();
    const provided = normalize(invoice.saleRef || "");
    const candidates = data.map((row, index) => ({ row, index })).filter(({ row }) =>
      row[0] && (provided ? normalize(row[0]) === provided :
        normalize(row[3]) === normalize(invoice.project) && normalize(row[4]) === normalize(invoice.unit))
    );
    if (candidates.length > 1 || (provided && candidates.length !== 1)) {
      return { error: "Use the exact sale reference from Client Sales." };
    }
    const match = candidates[0];
    if (!match && data.some(row => row[0] && normalize(row[4]) === normalize(invoice.unit))) {
      return { error: "That unit already appears in the register. Enter its existing sale reference to continue." };
    }
    if (match && (normalize(match.row[4]) !== normalize(invoice.unit) || normalize(match.row[19]) === "cancelled")) {
      return { error: "The sale reference points to a different unit or a cancelled sale." };
    }
    saleRef = match ? match.row[0] : "S" + String(Math.max(0, ...data.map(row =>
      Number(/^S(\d+)$/i.exec(String(row[0]))?.[1]) || 0)) + 1).padStart(2, "0");
    if (records.some(row => row[7] === saleRef)) return { error: "This sale already has an invoice in the register." };
    const rowIndex = match ? match.index + 2 : sales.getLastRow();
    const rowNumber = rowIndex + 1;
    if (!match) {
      requests.push(settleCells(sales.getSheetId(), rowIndex, 0, [saleRef, invoice.buyer, invoice.developer, invoice.project, invoice.unit]));
      requests.push(settleCells(sales.getSheetId(), rowIndex, 15, [0]));
      requests.push(settleCells(sales.getSheetId(), rowIndex, 16,
        [{ formulaValue: '=ROUND(L' + rowNumber + '-N' + rowNumber + '-O' + rowNumber + '-P' + rowNumber + ',2)' }]));
      requests.push(settleCells(sales.getSheetId(), rowIndex, 18,
        [{ formulaValue: '=L' + rowNumber + '+R' + rowNumber }, "Invoiced"]));
    }
    if (settleValidAmount(invoice.sellingPrice)) requests.push(settleCells(sales.getSheetId(), rowIndex, 6, [invoice.sellingPrice]));
    requests.push(settleCells(sales.getSheetId(), rowIndex, 7, [
      invoice.commissionBase ?? "", invoice.rate ?? "", invoice.commission, invoice.bonus, invoice.gross, invoice.vat, invoice.wht,
    ]));
  }
  requests.push(settleCells(register.getSheetId(), register.getLastRow(), 0, [
    invoiceNo, invoice.requestId, invoice.series, month, sequence, invoice.date, invoice.customer, saleRef,
    invoice.buyer, invoice.project, invoice.unit, invoice.base, invoice.vat, invoice.gross, invoice.wht, invoice.net,
    isProsper ? invoice.gross : "", "", invoice.periodStart || "", invoice.periodEnd || "", invoice.snapshot,
  ]));
  Sheets.Spreadsheets.batchUpdate({ requests }, SETTLE_MASTER);
  return { invoiceNo };
}

function settleReceipt(master, receipt) {
  if (!receipt.requestId || !settleValidDate(receipt.date) || !settleValidAmount(receipt.amount) ||
      !receipt.amount || !settleValidAmount(receipt.charges)) return { error: "Enter the payment date, receipt and any bank charges." };
  const log = master.getSheetByName("Collections Log");
  const existing = log.getDataRange().getValues();
  const key = "APP-" + receipt.requestId;
  const duplicate = existing.find(row => row[0] === key);
  if (duplicate) {
    return duplicate[3] === receipt.amount && String(duplicate[7]).startsWith(receipt.invoiceNo + " |")
      ? { received: true } : { error: "This payment reference already exists with different details." };
  }
  const register = master.getSheetByName("Invoice Register");
  const records = register.getDataRange().getValues();
  const rowIndex = records.findIndex(row => row[0] === receipt.invoiceNo);
  if (rowIndex < 1 || !records[rowIndex][7]) return { error: "Save a sales invoice before recording payment." };
  const record = records[rowIndex];
  const sales = master.getSheetByName("Client Sales");
  const saleRows = sales.getDataRange().getValues();
  const saleIndex = saleRows.findIndex(row => row[0] === record[7]);
  if (saleIndex < 2) return { error: "Sale reference is missing from Client Sales." };
  const row = saleRows[saleIndex];
  const received = settleRound((Number(row[15]) || 0) + receipt.amount);
  const charges = settleRound((Number(row[14]) || 0) + receipt.charges);
  Sheets.Spreadsheets.batchUpdate({ requests: [
    settleCells(log.getSheetId(), log.getLastRow(), 0, [key, record[7], receipt.date, receipt.amount, "THB", record[6],
      "Bank receipt entered in Subata Settle", receipt.invoiceNo + " | Bank charges THB " + receipt.charges]),
    settleCells(register.getSheetId(), rowIndex, 16, [
      settleRound((Number(record[16]) || 0) + receipt.amount), settleRound((Number(record[17]) || 0) + receipt.charges),
    ]),
    settleCells(sales.getSheetId(), saleIndex, 14, [charges, received]),
  ] }, SETTLE_MASTER);
  return { received: true };
}

function settleRound(amount) { return Math.round(amount * 100) / 100; }
function settleClose(left, right) { return Math.abs(left - right) < 0.005; }
function settleValidAmount(value) { return Number.isFinite(value) && value >= 0 && value <= 1e12; }
function settleValidDate(value) { return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value); }

function settleCells(sheetId, rowIndex, columnIndex, values) {
  return { updateCells: {
    start: { sheetId, rowIndex, columnIndex },
    rows: [{ values: values.map(value => ({
      userEnteredValue: typeof value === "number" ? { numberValue: value }
        : typeof value === "object" ? value : { stringValue: String(value) },
    })) }],
    fields: "userEnteredValue",
  } };
}


function settleInvoiceHistory(master, incoming) {
  if (!Array.isArray(incoming) || incoming.length > 20) return { error: "Invalid history request." };
  let sheet = master.getSheetByName("Editable Invoices");
  if (!sheet && !incoming.length) return { records: [] };
  if (!sheet) {
    sheet = master.insertSheet("Editable Invoices");
    sheet.appendRow(["History ID", "Saved time", "Issued", "Encrypted invoice"]);
    sheet.setFrozenRows(1);
  }
  const rows = sheet.getDataRange().getValues().slice(1);
  const index = new Map(rows.map((row, i) => [row[0], i]));
  const requests = [];
  for (const entry of incoming) {
    if (!entry || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(entry.id) ||
        !Number.isSafeInteger(entry.savedAt) || typeof entry.issued !== "boolean" ||
        typeof entry.token !== "string" || entry.token.length > 33000 ||
        !/^[A-Za-z0-9_.-]+$/.test(entry.token)) continue;
    const i = index.get(entry.id);
    const current = i === undefined ? null : rows[i];
    if (current && (current[2] === 1 || Number(current[1]) >= entry.savedAt)) continue;
    const next = [entry.id, entry.savedAt, entry.issued ? 1 : 0, entry.token];
    const position = i === undefined ? rows.length : i;
    index.set(entry.id, position);
    rows[position] = next;
    requests.push(settleCells(sheet.getSheetId(), position + 1, 0, next));
  }
  if (rows.length >= sheet.getMaxRows()) {
    requests.unshift({ appendDimension: { sheetId: sheet.getSheetId(), dimension: "ROWS",
      length: rows.length - sheet.getMaxRows() + 50 } });
  }
  if (requests.length) Sheets.Spreadsheets.batchUpdate({ requests }, SETTLE_MASTER);
  return { records: rows.map(row => ({ id: row[0], savedAt: row[1], issued: row[2] === 1, token: row[3] })) };
}

function settleLedger(master) {
  const register = master.getSheetByName("Invoice Register");
  const log = master.getSheetByName("Collections Log");
  const sales = master.getSheetByName("Client Sales");
  if (!register || !log || !sales) return { error: "A required Sales Master tab is missing." };
  const amount = value => String(Math.round((Number(value) || 0) * 100));
  const date = value => value instanceof Date
    ? Utilities.formatDate(value, "Asia/Bangkok", "yyyy-MM-dd") : String(value || "");
  const invoices = register.getDataRange().getValues().slice(1).filter(row => row[0]).map(row => ({
    reference: String(row[0]), customer: String(row[6]), date: date(row[5]),
    expected: amount(row[15]), withholding: amount(row[14]), received: amount(row[16]),
  }));
  const postedIds = log.getDataRange().getValues().slice(1).flatMap(row =>
    String(row[0]).startsWith("APP-") ? [String(row[0]).slice(4)] : []);
  return { ledger: { invoices, postedIds } };
}
