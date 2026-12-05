// In the Sales Master spreadsheet, add this as a bound Apps Script.
// Enable the Advanced Google Sheets service and set the script property SETTLE_SECRET.
// Deploy as a web app executing as the owner with access set to Anyone.
// Store its /exec URL and the same secret in Vercel Production as SETTLE_SHEETS_URL and SETTLE_SHEETS_SECRET.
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
      if (payload.action === "issue" || payload.action === "backupInvoice") return settleResponse(settleIssue(master, payload.invoice));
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
      !settleClose(invoice.gross - invoice.wht, invoice.net)) {
    return { error: "Check the invoice date, customer and amounts." };
  }
  const register = master.getSheetByName("Invoice Register");
  const records = register.getDataRange().getValues().slice(1);
  // Idempotent check by invoiceNo or requestId — overwrite existing row in place when requested.
  const priorIndex = records.findIndex(row => (invoice.invoiceNo && row[0] === invoice.invoiceNo) || row[1] === invoice.requestId);
  if (priorIndex !== -1 && !invoice.overwrite) {
    return { invoiceNo: records[priorIndex][0], backedUp: true };
  }
  const month = date.slice(0, 7);
  const sameMonth = records.filter(row => row[2] === invoice.series && row[3] === month);
  const sequence = priorIndex !== -1 && Number(records[priorIndex][4])
    ? Number(records[priorIndex][4])
    : Math.max(0, ...sameMonth.map(row => Number(row[4]) || 0)) + 1;
  const secondHalf = isProsper && Number(date.slice(8, 10)) > 15;
  const fallbackNo = isProsper
    ? "INV-" + month + (secondHalf ? "B-002" : "A-001")
    : "INV-" + month + String(sequence).padStart(3, "0");
  // Preserve the exact invoice number assigned by invoice-books.gs when provided
  const invoiceNo = priorIndex !== -1 && records[priorIndex][0]
    ? String(records[priorIndex][0]).trim()
    : (invoice.invoiceNo ? String(invoice.invoiceNo).trim() : fallbackNo);

  const requests = [];
  let saleRef = invoice.saleRef || (priorIndex !== -1 ? String(records[priorIndex][7] || "") : "");
  if (!isProsper && invoice.project && invoice.unit) {
    const sales = master.getSheetByName("Client Sales");
    const data = sales.getDataRange().getValues().slice(2);
    const normalize = value => String(value).trim().toLowerCase();
    const provided = normalize(invoice.saleRef || "");
    const candidates = data.map((row, index) => ({ row, index })).filter(({ row }) =>
      row[0] && (provided ? normalize(row[0]) === provided :
        normalize(row[3]) === normalize(invoice.project) && normalize(row[4]) === normalize(invoice.unit))
    );
    const match = candidates.length === 1 ? candidates[0] : null;
    saleRef = match ? match.row[0] : (invoice.saleRef || ("S" + String(Math.max(0, ...data.map(row =>
      Number(/^S(\d+)$/i.exec(String(row[0]))?.[1]) || 0)) + 1).padStart(2, "0")));
    const rowIndex = match ? match.index + 2 : sales.getLastRow();
    const rowNumber = rowIndex + 1;
    if (!match) {
      requests.push(settleCells(sales.getSheetId(), rowIndex, 0, [saleRef, invoice.buyer || "", invoice.developer || "", invoice.project, invoice.unit]));
      requests.push(settleCells(sales.getSheetId(), rowIndex, 15, [0]));
      requests.push(settleCells(sales.getSheetId(), rowIndex, 16,
        [{ formulaValue: '=ROUND(L' + rowNumber + '-N' + rowNumber + '-O' + rowNumber + '-P' + rowNumber + ',2)' }]));
      requests.push(settleCells(sales.getSheetId(), rowIndex, 18,
        [{ formulaValue: '=L' + rowNumber + '+R' + rowNumber }, "Invoiced"]));
    }
    if (settleValidAmount(invoice.sellingPrice)) requests.push(settleCells(sales.getSheetId(), rowIndex, 6, [invoice.sellingPrice]));
    if (settleValidAmount(invoice.commission) && settleValidAmount(invoice.bonus)) {
      requests.push(settleCells(sales.getSheetId(), rowIndex, 7, [
        invoice.commissionBase ?? "", invoice.rate ?? "", invoice.commission, invoice.bonus, invoice.gross, invoice.vat, invoice.wht,
      ]));
    }
  }
  const targetRowIndex = priorIndex !== -1 ? priorIndex + 1 : register.getLastRow();
  const priorReceived = priorIndex !== -1 ? records[priorIndex][16] : "";
  const priorDiff = priorIndex !== -1 ? records[priorIndex][17] : "";
  requests.push(settleCells(register.getSheetId(), targetRowIndex, 0, [
    invoiceNo, invoice.requestId, invoice.series, month, sequence, invoice.date, invoice.customer, saleRef,
    invoice.buyer || "", invoice.project || "", invoice.unit || "", invoice.base, invoice.vat, invoice.gross, invoice.wht, invoice.net,
    isProsper ? invoice.gross : priorReceived, isProsper ? "" : priorDiff, invoice.periodStart || "", invoice.periodEnd || "", invoice.snapshot || "",
  ]));
  Sheets.Spreadsheets.batchUpdate({ requests }, SETTLE_MASTER);
  return { invoiceNo, backedUp: true, overwritten: priorIndex !== -1 };
}

function settleReceipt(master, receipt) {
  if (!receipt.requestId || !settleValidDate(receipt.date) || !settleValidAmount(receipt.amount) ||
      !receipt.amount || !settleValidAmount(receipt.charges)) return { error: "Enter the payment date, receipt and any bank charges." };
  const log = master.getSheetByName("Collections Log");
  const existing = log.getDataRange().getValues();
  const key = "APP-" + receipt.requestId;
  const duplicate = existing.find(row => row[0] === key);
  if (duplicate) {
    return { received: true, backedUp: true };
  }
  const register = master.getSheetByName("Invoice Register");
  const records = register.getDataRange().getValues();
  const rowIndex = records.findIndex(row => row[0] === receipt.invoiceNo);
  const requests = [];

  if (rowIndex >= 1) {
    const record = records[rowIndex];
    const saleRef = record[7] || "";
    const customer = record[6] || receipt.customer || "Developer";
    requests.push(settleCells(log.getSheetId(), log.getLastRow(), 0, [
      key, saleRef, receipt.date, receipt.amount, "THB", customer,
      "Bank receipt entered in Subata Settle", receipt.invoiceNo + " | Bank charges THB " + receipt.charges
    ]));
    requests.push(settleCells(register.getSheetId(), rowIndex, 16, [
      settleRound((Number(record[16]) || 0) + receipt.amount), settleRound((Number(record[17]) || 0) + receipt.charges),
    ]));
    if (saleRef) {
      const sales = master.getSheetByName("Client Sales");
      const saleRows = sales.getDataRange().getValues();
      const saleIndex = saleRows.findIndex(row => row[0] === saleRef);
      if (saleIndex >= 2) {
        const row = saleRows[saleIndex];
        const received = settleRound((Number(row[15]) || 0) + receipt.amount);
        const charges = settleRound((Number(row[14]) || 0) + receipt.charges);
        requests.push(settleCells(sales.getSheetId(), saleIndex, 14, [charges, received]));
      }
    }
  } else {
    // Still log the collection even if the invoice isn't yet in Invoice Register
    requests.push(settleCells(log.getSheetId(), log.getLastRow(), 0, [
      key, "", receipt.date, receipt.amount, "THB", receipt.customer || "Subata Settle",
      "Bank receipt entered in Subata Settle", receipt.invoiceNo + " | Bank charges THB " + receipt.charges
    ]));
  }

  Sheets.Spreadsheets.batchUpdate({ requests }, SETTLE_MASTER);
  return { received: true, backedUp: true };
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
    if (current && Number(current[1]) >= entry.savedAt) continue;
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
