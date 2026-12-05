const RECON_ID = /^[a-zA-Z0-9_-]{15,150}$/;
const RECON_HEADERS = ["Kind", "ID", "Bank", "Date", "Description", "Reference", "Debit THB", "Credit THB",
  "Balance THB", "Status", "Category", "Note", "Evidence / source IDs", "Record JSON", "Open items", "Allocations"];

function reconRoot() {
  const id = properties().getProperty("RECON_FOLDER_ID");
  requireOffice(id && RECON_ID.test(id), "Set RECON_FOLDER_ID to the restricted My Drive folder.");
  const response = googleFetch("https://www.googleapis.com/drive/v3/files/" + id +
    "?fields=ownedByMe,trashed,inheritedPermissionsDisabled,permissions(role,view)", { method: "get" });
  requireOffice(response.getResponseCode() === 200, "Could not verify the reconciliation folder's Drive permissions.");
  const folder = JSON.parse(response.getContentText());
  const permissions = folder.permissions || [];
  requireOffice(folder.ownedByMe === true && !folder.trashed &&
    permissions.some(permission => permission.role === "owner") &&
    permissions.every(permission => permission.role === "owner" ||
      (folder.inheritedPermissionsDisabled === true && permission.role === "reader" && permission.view === "metadata")),
    "The reconciliation folder must grant content access only to its owner.");
  return DriveApp.getFolderById(id);
}

function reconMonth(month, create) {
  requireOffice(/^20\d\d-(0[1-9]|1[0-2])$/.test(month), "Choose a valid month.");
  return child(reconRoot(), month, create);
}

function reconSheet(month, create) {
  const id = properties().getProperty("RECON_SHEET_ID");
  requireOffice(id && RECON_ID.test(id), "Set RECON_SHEET_ID to the spreadsheet in the reconciliation folder.");
  const folder = reconRoot(), file = ownerOnly(DriveApp.getFileById(id));
  requireOffice(entries(file.getParents()).some(parent => parent.getId() === folder.getId()),
    "Move the reconciliation spreadsheet into the restricted folder.");
  const book = SpreadsheetApp.openById(id);
  const name = "Recon " + month;
  return book.getSheetByName(name) || (create ? book.insertSheet(name) : null);
}

function reconLoad(sheet) {
  if (!sheet || !sheet.getLastRow()) return { version: 0, data: null };
  const cells = sheet.getRange(1, 1, sheet.getLastRow(), RECON_HEADERS.length).getValues();
  requireOffice(cells[0][0] === "Kind" && cells[1]?.[0] === "Month", "The reconciliation sheet layout was changed.");
  const state = JSON.parse(cells[1][13]);
  const data = { accounts: state.accounts, closed: state.closed, statements: [], rows: [] };
  for (const cell of cells.slice(2)) {
    if (cell[0] === "Statement") data.statements.push(JSON.parse(cell[13]));
    if (cell[0] === "Transaction") data.rows.push(JSON.parse(cell[13]));
  }
  return { version: state.version, key: state.key, fingerprint: state.fingerprint, data };
}

function reconEvidence(folder, id) {
  requireOffice(folder && RECON_ID.test(id), "No saved evidence for this file.");
  const file = ownerOnly(DriveApp.getFileById(id));
  requireOffice(!file.isTrashed() && entries(file.getParents()).some(parent => parent.getId() === folder.getId()),
    "File is outside this reconciliation month or was removed.");
  return file;
}

function reconFile(file) {
  return { id: file.getId(), name: file.getName(), mime: file.getMimeType(), size: file.getSize() };
}

function reconSave(p, sheet, prior) {
  requireOffice(sameKey(p.key) && Number.isInteger(p.version) && p.version >= 0, "Invalid save version.");
  const data = p.data, fingerprint = digest(JSON.stringify(data));
  if (p.key === prior.key) {
    requireOffice(fingerprint === prior.fingerprint, "This save key already belongs to another version.");
    return { version: prior.version };
  }
  if (p.version !== prior.version) return { code: "conflict", error: "Another device saved this month. Reopen the saved month before making more changes." };
  const folder = reconMonth(p.month, false);
  const evidence = new Set(folder ? entries(folder.getFiles()).filter(file => !file.isTrashed()).map(file => file.getId()) : []);
  const allowed = id => requireOffice(evidence.has(id), "An evidence file is no longer available in this month.");
  const version = prior.version + 1;
  const state = { version, key: p.key, fingerprint, accounts: data.accounts, closed: data.closed };
  // Treat statement text as input, including values beginning with a formula marker.
  const text = value => typeof value === "string" && /^[=+'-]/.test(value) ? "'" + value : value;
  const amount = value => value === "" ? "" : Number(String(value).replace(/,/g, ""));
  const records = [
    RECON_HEADERS,
    ["Month", p.month, "", "", "", "", "", "", "", data.closed ? "Closed" : "Draft", "", "", "", JSON.stringify(state), "", ""],
    ...data.statements.map(statement => {
      requireOffice(statement.evidence && ["BBL", "UOB"].includes(statement.bank), "Upload every source before saving.");
      allowed(statement.evidence.id);
      return ["Statement", statement.key, statement.bank, "", statement.evidence.name, "", "", "", "", "", "", "", statement.evidence.id, JSON.stringify(statement), "", ""];
    }),
    ...data.rows.map(row => {
      const match = row.match || row.draftMatch;
      const documents = (match?.documents || []).map(doc => doc.file.id);
      documents.forEach(allowed);
      requireOffice(!row.source || data.statements.some(s => s.key === row.source && s.bank === row.bank), "A bank row has a missing source.");
      return ["Transaction", row.id, row.bank, row.date, row.description, row.reference,
        row.reviewed ? amount(row.debit) : row.debit, row.reviewed ? amount(row.credit) : row.credit,
        row.reviewed ? amount(row.balance) : row.balance, !row.reviewed ? "Review" : row.match ? "Confirmed" : "Open",
        match?.category || "", match?.note || "", [row.source, ...documents].filter(Boolean).join(", "), JSON.stringify(row),
        (p.openItems?.[row.id] || []).join(" | "),
        (match?.allocations || []).map(a => a.ref + ": " + (a.amount / 100).toFixed(2) + " cash, " +
          (a.withholding / 100).toFixed(2) + " withholding").join(" | ")];
    }),
  ];
  requireOffice(records.every(record => record.every(value => String(value).length <= 45000)), "A spreadsheet row is too large.");
  // One write replaces the prior revision under the script lock, including any deleted rows.
  const last = Math.max(records.length, sheet.getLastRow());
  while (records.length < last) records.push(Array(RECON_HEADERS.length).fill(""));
  if (sheet.getMaxRows() < last) sheet.insertRowsAfter(sheet.getMaxRows(), last - sheet.getMaxRows());
  sheet.getRange(1, 1, last, RECON_HEADERS.length).setValues(records.map(record => record.map(text)));
  SpreadsheetApp.flush();
  return { version };
}

function reconcile(p) {
  const month = p.month;
  const sheet = reconSheet(month, p.op === "reconSave");
  if (p.op === "reconLoad" || p.op === "reconSave") {
    const prior = reconLoad(sheet);
    if (p.op === "reconSave") return reconSave(p, sheet, prior);
    return { version: prior.version, data: prior.data };
  }
  const folder = reconMonth(month, p.op !== "reconRead");
  if (p.op === "reconStart" || p.op === "reconChunk") {
    const result = uploadOffice({ ...p, target: {} });
    if (p.op === "reconChunk" || result.offset === p.size) {
      const matches = entries(folder.getFiles()).filter(file => !file.isTrashed() && file.getDescription() === p.key);
      if (matches.length === 1) return { ...result, file: reconFile(ownerOnly(matches[0])) };
    }
    return result;
  }
  if (p.op === "reconLink") {
    requireOffice(typeof p.id === "string" && RECON_ID.test(p.id), "Enter a Google Drive document link.");
    const key = "recon-copy:" + p.id;
    const existing = entries(folder.getFiles()).find(file => !file.isTrashed() && file.getDescription() === key);
    if (existing) return { file: reconFile(ownerOnly(existing)) };
    const source = DriveApp.getFileById(p.id);
    requireOffice(!source.isTrashed() && !["application/vnd.google-apps.shortcut", "application/vnd.google-apps.folder"].includes(source.getMimeType()), "Choose a document the Drive owner can read.");
    const files = entries(source.getParents());
    if (files.some(parent => parent.getId() === folder.getId())) return { file: reconFile(ownerOnly(source)) };
    const native = source.getMimeType().startsWith("application/vnd.google-apps.");
    requireOffice(native || source.getSize() <= 104857600, "Choose an evidence file up to 100 MB.");
    const name = safeName(source.getName()) + (native ? ".pdf" : "");
    // Apply the idempotency key as part of Drive creation. Linked Google Docs export as PDF.
    let copy;
    if (native) {
      const blob = source.getAs(MimeType.PDF).setName(name);
      const boundary = "recon-" + Utilities.getUuid();
      const prefix = "--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" +
        JSON.stringify({name, description:key, parents:[folder.getId()]}) +
        "\r\n--" + boundary + "\r\nContent-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\n";
      copy = googleFetch("https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart", {
        method:"post", contentType:"multipart/related; boundary=" + boundary,
        payload:prefix + Utilities.base64Encode(blob.getBytes()) + "\r\n--" + boundary + "--\r\n",
      });
    } else {
      copy = googleFetch("https://www.googleapis.com/drive/v3/files/" + p.id + "/copy", {
        method:"post", contentType:"application/json",
        payload:JSON.stringify({name, description:key, parents:[folder.getId()]}),
      });
    }
    requireOffice([200,201].includes(copy.getResponseCode()), "Drive could not copy this document. Check its permissions.");
    return { file: reconFile(reconEvidence(folder, JSON.parse(copy.getContentText()).id)) };
  }
  if (p.op === "reconRead") {
    const file = reconEvidence(folder, p.id), size = file.getSize(), offset = p.offset;
    requireOffice(Number.isInteger(offset) && offset >= 0 && offset <= size, "Invalid evidence offset.");
    if (offset === size) return { bytes: "", next: size, size };
    const end = Math.min(offset + 1024 * 1024, size);
    const reply = googleFetch("https://www.googleapis.com/drive/v3/files/" + file.getId() + "?alt=media", {
      headers: { Range: "bytes=" + offset + "-" + (end - 1) }, method: "get",
    });
    requireOffice(reply.getResponseCode() === 206 || (offset === 0 && end === size && reply.getResponseCode() === 200), "Drive could not retrieve this evidence.");
    const bytes = reply.getContent();
    requireOffice(bytes.length === end - offset, "Drive returned an incomplete file.");
    return { bytes: Utilities.base64Encode(bytes), next: end, size };
  }
  throw Error("Unknown reconciliation action.");
}

// Run once in the Apps Script editor as the owner to verify OAuth and folder access.
function authorizeReconciliation() {
  reconSheet("2000-01", false);
}
