// Bound Apps Script for "Subata Realty | Finance & Management Master Ledger"
// Spreadsheet ID: 1S2EmlZybCb4iNC5cTCFmsp7whUottIdcKIn2zsyo_2k
// Script Properties required:
//   FINANCE_SECRET = <random strong passphrase matching Vercel FINANCE_SHEETS_SECRET>
// Optional Script Property:
//   EXPENSE_RECEIPTS_FOLDER_ID = <Google Drive folder ID for uploaded receipt photos>
// Deploy as Web app: Execute as Me, Who has access: Anyone.

const FINANCE_MASTER_ID = "1S2EmlZybCb4iNC5cTCFmsp7whUottIdcKIn2zsyo_2k";
const DEFAULT_EXPENSE_RECEIPTS_FOLDER_ID = "1TuNM1JAnnGCMWNyWqg5o5uaQS0r8Gx7e";
const DEFAULT_PROSPER_SLIPS_FOLDER_ID = "1KTAVHXe56BQHjWRjlXsAyCP2KVX6UnIa";
const DEFAULT_SAVED_INVOICES_FOLDER_ID = "1Ufl6pcoSSd26FjlqULVVyoWKGxnEiaQK";
const DEFAULT_COMPANY_STAMP_FILE_ID = "1s6kySrumtQh9IHFlmjoQMP3OwpSzMgG7";
const FALLBACK_COMPANY_STAMP_FILE_ID = "1Zi2o3IPeCQujwWYS1zyeE3Z9T-hmcQzg";

const ENTRY_SHEETS = {
  Amit: "12 Amit Entry",
  Aneesh: "13 Aneesh Entry",
  Alaknanda: "14 Alaknanda Entry",
};

function doPost(e) {
  try {
    const { secret, payload } = JSON.parse(e.postData.contents);
    const configured = PropertiesService.getScriptProperties().getProperty("FINANCE_SECRET");
    if (!configured || secret !== configured) {
      return jsonOut({ error: "Unauthorized." });
    }
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(8000)) {
      return jsonOut({ error: "Finance Master Ledger is busy. Please retry." });
    }
    try {
      if (payload.action === "getCompanyStamp") return jsonOut(getCompanyStamp());
      if (payload.action === "uploadProsperSlip") return jsonOut(uploadProsperSlip(payload.slip || {}));
      if (payload.action === "saveInvoicePdf") return jsonOut(saveInvoicePdf(payload.doc || {}));
      const ss = SpreadsheetApp.openById(FINANCE_MASTER_ID);
      if (payload.action === "meta") return jsonOut(readMeta(ss));
      if (payload.action === "reconciliationExpenses") {
        if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(payload.month)) return jsonOut({ error: "Invalid month." });
        const start = new Date(payload.month + "-01T00:00:00Z");
        const end = new Date(start);
        start.setUTCDate(-30);
        end.setUTCMonth(end.getUTCMonth() + 1, 31);
        return jsonOut(readMeta(ss, [start.toISOString().slice(0, 10), end.toISOString().slice(0, 10)]));
      }
      if (payload.action === "addExpense") return jsonOut(addExpense(ss, payload.expense || {}));
      return jsonOut({ error: "Unknown action." });
    } finally {
      lock.releaseLock();
    }
  } catch (err) {
    return jsonOut({ error: err && err.message ? err.message : "Finance Master unavailable." });
  }
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function readMeta(ss, reconciliationRange) {
  const listsSheet = ss.getSheetByName("08 Lists & Rules");
  const categories = [];
  const countries = [];
  const currencies = [];
  const businessStatuses = [];
  const paymentStatuses = [];

  if (listsSheet) {
    const rows = listsSheet.getDataRange().getValues().slice(1);
    for (const r of rows) {
      if (r[1]) businessStatuses.push(String(r[1]).trim());
      if (r[3]) paymentStatuses.push(String(r[3]).trim());
      if (r[5]) categories.push(String(r[5]).trim());
      if (r[6]) countries.push(String(r[6]).trim());
      if (r[7]) currencies.push(String(r[7]).trim());
    }
  }

  const totals = { THB: 0, INR: 0, USD: 0 };
  const byPayer = {};
  const recentByPayer = {};
  const recent = [];

  Object.entries(ENTRY_SHEETS).forEach(([payer, sheetName]) => {
    const sh = ss.getSheetByName(sheetName);
    byPayer[payer] = { THB: 0, INR: 0, USD: 0, count: 0 };
    const payerEntries = [];
    if (!sh) {
      recentByPayer[payer] = [];
      return;
    }
    const values = sh.getDataRange().getValues();
    for (let i = 1; i < values.length; i++) {
      const row = values[i];
      const fCol = String(row[5] || "").trim();
      if (fCol.toLowerCase() === "total spent") break;
      const dateVal = row[1];
      const amt = Number(row[6]);
      const purpose = String(row[10] || "").trim();
      if (!dateVal && !purpose && !Number.isFinite(amt)) continue;
      if (!Number.isFinite(amt) || amt <= 0 || !fCol) continue;

      const curr = fCol.toUpperCase();
      if (totals[curr] !== undefined) totals[curr] = Math.round((totals[curr] + amt) * 100) / 100;
      if (byPayer[payer][curr] !== undefined) {
        byPayer[payer][curr] = Math.round((byPayer[payer][curr] + amt) * 100) / 100;
      }
      byPayer[payer].count += 1;

      const dateStr =
        dateVal instanceof Date
          ? Utilities.formatDate(dateVal, "Asia/Bangkok", "yyyy-MM-dd")
          : String(dateVal || "");

      const entry = {
        rowNumber: i + 1,
        payer,
        date: dateStr,
        country: String(row[4] || ""),
        currency: curr,
        amount: amt,
        vendor: String(row[7] || ""),
        category: String(row[8] || ""),
        purpose,
        paymentMethod: String(row[13] || ""),
        businessStatus: String(row[14] || ""),
        paymentStatus: String(row[15] || ""),
        evidenceUrl: String(row[16] || ""),
        postingStatus: String(row[20] || ""),
      };
      payerEntries.push(entry);
      recent.push(entry);
    }
    payerEntries.sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.rowNumber - a.rowNumber);
    recentByPayer[payer] = payerEntries.slice(0, 15);
  });

  recent.sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.rowNumber - a.rowNumber);

  if (reconciliationRange) {
    const [from, through] = reconciliationRange;
    const entries = recent.filter(entry => entry.currency === "THB" && entry.date >= from && entry.date <= through);
    return { expenses: entries.slice(0, 3000), truncated: entries.length > 3000 };
  }
  return {
    ok: true,
    lists: {
      categories: categories.length ? categories : ["Marketing", "Travel & Site Visits", "Software & Technology", "Client Entertainment", "Accounting & Legal", "Office & Admin"],
      countries: countries.length ? countries : ["Thailand", "India", "Other"],
      currencies: currencies.length ? currencies : ["THB", "INR", "USD"],
      businessStatuses: businessStatuses.length ? businessStatuses : ["Business", "Needs Review", "Personal"],
      paymentStatuses: paymentStatuses.length ? paymentStatuses : ["Paid", "Unpaid", "Pending"],
    },
    totals,
    byPayer,
    recentByPayer,
    recent: recent.slice(0, 45),
  };
}

function getReceiptsFolder() {
  const configuredId = PropertiesService.getScriptProperties().getProperty("EXPENSE_RECEIPTS_FOLDER_ID") || DEFAULT_EXPENSE_RECEIPTS_FOLDER_ID;
  if (configuredId) {
    try {
      return DriveApp.getFolderById(configuredId);
    } catch (_) {}
  }
  const existing = DriveApp.getFoldersByName("Subata Settle Expense Receipts");
  if (existing.hasNext()) return existing.next();
  return DriveApp.createFolder("Subata Settle Expense Receipts");
}

function getProsperSlipsFolder() {
  const configuredId = PropertiesService.getScriptProperties().getProperty("PROSPER_SLIPS_FOLDER_ID") || DEFAULT_PROSPER_SLIPS_FOLDER_ID;
  if (configuredId) {
    try {
      return DriveApp.getFolderById(configuredId);
    } catch (_) {}
  }
  const existing = DriveApp.getFoldersByName("Prosper Payment Slips");
  if (existing.hasNext()) return existing.next();
  return DriveApp.createFolder("Prosper Payment Slips");
}

function uploadProsperSlip(slip) {
  const base64 = String(slip.fileBase64 || "").trim();
  const mime = String(slip.fileMime || "image/jpeg").trim();
  if (!base64) return { error: "Missing payment slip image." };
  const allowedMimes = ["image/jpeg", "image/png", "image/webp", "image/gif", "image/bmp", "image/tiff"];
  if (allowedMimes.indexOf(mime.toLowerCase()) === -1) return { error: "Unsupported image format." };

  const ext = mime === "image/png" ? ".png" : mime === "image/webp" ? ".webp" : ".jpg";
  const invPart = String(slip.invoiceNo || "").trim();
  const datePart = String(slip.date || "").trim();
  const refPart = String(slip.bankReference || "").trim();
  const parts = [invPart || "Prosper", datePart, refPart].filter(Boolean);
  const safeName = (parts.join("_") || "prosper-payment-slip").replace(/[^A-Za-z0-9._-]/g, "_") + ext;
  const folder = getProsperSlipsFolder();

  // Block duplicates: check exact filename, same invoiceNo prefix, or same bankReference.
  const exactMatches = folder.getFilesByName(safeName);
  if (exactMatches.hasNext()) {
    const existing = exactMatches.next();
    return {
      ok: false,
      duplicate: true,
      error: "Already saved in Google Drive (" + existing.getName() + "). Duplicate upload blocked.",
      evidenceUrl: existing.getUrl(),
      fileName: existing.getName(),
    };
  }
  const safeInvPrefix = invPart ? invPart.replace(/[^A-Za-z0-9._-]/g, "_") + "_" : "";
  const safeRefToken = refPart ? refPart.replace(/[^A-Za-z0-9._-]/g, "_") : "";
  if (safeInvPrefix || safeRefToken) {
    const allFiles = folder.getFiles();
    while (allFiles.hasNext()) {
      const f = allFiles.next();
      if (f.isTrashed()) continue;
      const name = f.getName();
      if ((safeInvPrefix && name.indexOf(safeInvPrefix) === 0) || (safeRefToken && name.indexOf(safeRefToken) !== -1)) {
        return {
          ok: false,
          duplicate: true,
          error: "Already saved in Google Drive (" + name + "). Duplicate upload blocked.",
          evidenceUrl: f.getUrl(),
          fileName: name,
        };
      }
    }
  }

  const bytes = Utilities.base64Decode(base64);
  const blob = Utilities.newBlob(bytes, mime, safeName);
  const file = folder.createFile(blob);
  return { ok: true, evidenceUrl: file.getUrl(), fileName: safeName };
}

function getSavedInvoicesFolder() {
  const configuredId = PropertiesService.getScriptProperties().getProperty("SAVED_INVOICES_FOLDER_ID") || DEFAULT_SAVED_INVOICES_FOLDER_ID;
  if (configuredId) {
    try {
      return DriveApp.getFolderById(configuredId);
    } catch (_) {}
  }
  const existing = DriveApp.getFoldersByName("Saved Invoices");
  if (existing.hasNext()) return existing.next();
  return DriveApp.createFolder("Saved Invoices");
}

function saveInvoicePdf(doc) {
  const invoiceNo = String(doc.invoiceNo || "").trim();
  const html = String(doc.html || "").trim();
  if (!invoiceNo || !html) return { error: "Missing invoice number or HTML content." };

  const safeInv = invoiceNo.replace(/[^A-Za-z0-9._-]/g, "_");
  const label = String(doc.label || "").trim().replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);
  const baseName = label ? safeInv + "_" + label : safeInv;
  const pdfName = baseName + ".pdf";
  const folder = getSavedInvoicesFolder();

  // Overwrite any prior PDF version for this invoice number so only one latest copy exists in Saved Invoices.
  let overwritten = false;
  const files = folder.getFiles();
  while (files.hasNext()) {
    const existing = files.next();
    if (existing.isTrashed()) continue;
    const name = existing.getName();
    if (name === pdfName || name === safeInv + ".pdf" || name.indexOf(safeInv + "_") === 0) {
      existing.setTrashed(true);
      overwritten = true;
    }
  }

  const pdfBlob = Utilities.newBlob(html, "text/html", baseName + ".html").getAs("application/pdf").setName(pdfName);
  const created = folder.createFile(pdfBlob);
  return { ok: true, pdfUrl: created.getUrl(), fileName: pdfName, overwritten };
}

function getCompanyStamp() {
  const configured = PropertiesService.getScriptProperties().getProperty("COMPANY_STAMP_FILE_ID");
  const candidates = [configured, DEFAULT_COMPANY_STAMP_FILE_ID, FALLBACK_COMPANY_STAMP_FILE_ID].filter(Boolean);
  for (var i = 0; i < candidates.length; i++) {
    try {
      const file = DriveApp.getFileById(candidates[i]);
      if (file.isTrashed()) continue;
      const blob = file.getBlob();
      return {
        ok: true,
        mime: blob.getContentType() || "image/png",
        base64: Utilities.base64Encode(blob.getBytes()),
      };
    } catch (_) {}
  }
  return { error: "Company stamp file was not found in Google Drive." };
}

function addExpense(ss, exp) {
  const payer = String(exp.payer || "").trim();
  const sheetName = ENTRY_SHEETS[payer];
  if (!sheetName) return { error: "Invalid payer. Choose Amit, Aneesh, or Alaknanda." };
  const sh = ss.getSheetByName(sheetName);
  if (!sh) return { error: "Missing entry sheet: " + sheetName };

  const date = String(exp.date || "").trim();
  const amount = Number(exp.amount);
  const currency = String(exp.currency || "THB").trim().toUpperCase();
  const purpose = String(exp.purpose || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(amount) || amount <= 0 || !purpose) {
    return { error: "Enter a valid date, positive amount, and purpose." };
  }

  let evidenceUrl = String(exp.evidenceUrl || "").trim();
  if (exp.receiptBase64 && exp.receiptMime) {
    const bytes = Utilities.base64Decode(String(exp.receiptBase64));
    const safeName = (payer + "_" + date + "_" + (exp.receiptName || "receipt.jpg")).replace(/[^A-Za-z0-9._-]/g, "_");
    const blob = Utilities.newBlob(bytes, String(exp.receiptMime), safeName);
    const folder = getReceiptsFolder();
    const file = folder.createFile(blob);
    evidenceUrl = file.getUrl();
  }

  // Find the first unused row BEFORE any summary/Total Spent row
  const values = sh.getDataRange().getValues();
  let targetRow = -1;
  let summaryRow = -1;
  for (let i = 1; i < values.length; i++) {
    const row = values[i];
    const fCol = String(row[5] || "").trim().toLowerCase();
    if (fCol === "total spent") {
      summaryRow = i + 1;
      break;
    }
    const hasData = Boolean(row[1] || row[6] || row[10]);
    if (!hasData) {
      targetRow = i + 1;
      break;
    }
  }

  if (targetRow === -1) {
    if (summaryRow > 1) {
      sh.insertRowBefore(summaryRow);
      targetRow = summaryRow;
    } else {
      targetRow = sh.getLastRow() + 1;
    }
  }

  const rowValues = [
    "WEB", // A: Entry Status (system)
    date, // B: Date
    "EXPENSE", // C: Type
    payer, // D: Payer
    String(exp.country || (currency === "INR" ? "India" : "Thailand")).trim(), // E: Country
    currency, // F: Currency
    Math.round(amount * 100) / 100, // G: Amount
    String(exp.vendor || "").trim(), // H: Vendor / Payee
    String(exp.category || "Office & Admin").trim(), // I: Category
    String(exp.subcategory || "").trim(), // J: Subcategory
    purpose, // K: Purpose
    String(exp.property || "").trim(), // L: Client / Property
    String(exp.trip || "").trim(), // M: Trip / Campaign
    String(exp.paymentMethod || "").trim(), // N: Payment Method
    String(exp.businessStatus || "Business").trim(), // O: Business Status
    String(exp.paymentStatus || "Paid").trim(), // P: Payment Status
    evidenceUrl, // Q: Evidence URL
    "", // R: Related Transaction ID
    String(exp.notes || "").trim(), // S: Notes
    "", // T: Transaction ID (system)
    "Pending Review", // U: Posting Status (system)
    new Date().toISOString(), // V: Recorded At (system)
  ];

  sh.getRange(targetRow, 1, 1, rowValues.length).setValues([rowValues]);
  return { ok: true, rowNumber: targetRow, evidenceUrl };
}
