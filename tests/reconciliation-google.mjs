import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createContext, runInContext } from "node:vm";

const folderId = "fixture_folder_root";
const sheetId = "fixture_sheet_root";
export const secret = "synthetic-test-only";
const props = new Map([
  ["RECON_FOLDER_ID", folderId], ["RECON_SHEET_ID", sheetId],
  ["RECON_SECRET_SHA256", createHash("sha256").update(secret).digest("hex")],
]);
const counter = (() => { let i = 0; return () => String(++i).padStart(8, "0"); })();
const files = new Map();
const folders = new Map();
const uploads = new Map();
const tabs = new Map();
const iterator = items => ({ index: 0, hasNext() { return this.index < items.length; }, next() { return items[this.index++]; } });
const privateAccess = {
  getSharingAccess: () => "PRIVATE", getEditors: () => [], getViewers: () => [], isTrashed: () => false,
};
function folder(name, id = "fixture_folder_" + counter()) {
  const child = {
    ...privateAccess, getId: () => id, getFoldersByName: n => iterator(child.folders.filter(f => f.name === n)),
    createFolder(n) { const next = folder(n); child.folders.push(next); return next; },
    getFiles: () => iterator([...files.values()].filter(file => file.parent === child)),
    getFilesByName: n => iterator([...files.values()].filter(file => file.parent === child && file.getName() === n)),
    name, folders: [],
  };
  folders.set(id, child);
  return child;
}
function file(name, mime, parent, description, bytes, id = "fixture_file_" + counter()) {
  const item = {
    ...privateAccess, parent, bytes, getId: () => id, getName: () => name, getMimeType: () => mime,
    getDescription: () => description, getSize: () => bytes.length, getParents: () => iterator([parent]),
  };
  files.set(id, item);
  return item;
}
const root = folder("Reconciliation", folderId);
file("Reconciliation", "sheet", root, "", Buffer.alloc(0), sheetId);
const existingBill = file("existing-receipt.pdf", "application/pdf", folder("Expenses"), "", Buffer.from("%PDF-1.4\n%%EOF"));
function tab(name) {
  const item = {
    data: [], getLastRow: () => item.data.findLastIndex(row => row.some(value => value !== "")) + 1,
    getMaxRows: () => 5000,
    getRange: () => ({
      getValues: () => structuredClone(item.data),
      setValues: values => { item.data = structuredClone(values); },
    }),
  };
  tabs.set(name, item);
  return item;
}
const reply = (status, data = "", headers = {}) => ({
  getResponseCode: () => status, getHeaders: () => headers, getContentText: () => data, getContent: () => Buffer.from(data),
});
let unavailable = "";
let contentShared = false;
const vm = createContext({
  DriveApp: { Access: { PRIVATE: "PRIVATE" }, getFolderById: id => folders.get(id), getFileById: id => files.get(id) },
  SpreadsheetApp: { openById: () => ({ getSheetByName: name => tabs.get(name), insertSheet: tab }), flush() {} },
  PropertiesService: { getScriptProperties: () => ({
    getProperty: key => props.get(key), setProperty: (key, value) => props.set(key, value),
    deleteProperty: key => props.delete(key), getProperties: () => Object.fromEntries(props),
  }) },
  ScriptApp: { getOAuthToken: () => "fake" },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
  ContentService: { MimeType: { JSON: "json" }, createTextOutput: text => ({ setMimeType: () => text }) },
  Utilities: {
    DigestAlgorithm: { SHA_256: "sha256" }, computeDigest: (algorithm, text) => Array.from(createHash(algorithm).update(text).digest()),
    base64Encode: bytes => Buffer.from(bytes).toString("base64"), base64Decode: raw => Array.from(Buffer.from(raw, "base64"), byte => byte > 127 ? byte - 256 : byte),
  },
  UrlFetchApp: {
    fetch(url, options) {
      if (url.startsWith("https://www.googleapis.com/drive/v3/files/" + folderId + "?fields=")) {
        return reply(200, JSON.stringify({
          ownedByMe: true, trashed: false, inheritedPermissionsDisabled: true,
          permissions: [{ role: "owner" }, { role: "reader", ...(contentShared ? {} : { view: "metadata" }) }],
        }));
      }
      if (url.endsWith("uploadType=resumable")) {
        const id = "mock:upload:" + counter();
        uploads.set(id, { meta: JSON.parse(options.payload), bytes: Buffer.alloc(0) });
        return reply(200, "", { Location: id });
      }
      if (url.startsWith("mock:upload:")) {
        const [start, end, size] = options.headers["Content-Range"].match(/\d+/g).map(Number);
        const session = uploads.get(url);
        if (start !== session.bytes.length) throw Error("Fixture has wrong upload offset");
        session.bytes = Buffer.concat([session.bytes, Buffer.from(options.payload)]);
        if (end + 1 < size) return reply(308, "", { Range: "bytes=0-" + end });
        const meta = session.meta;
        const stored = file(meta.name, meta.mimeType, folders.get(meta.parents[0]), meta.description, session.bytes);
        return reply(201, JSON.stringify({ id: stored.getId() }));
      }
      const id = url.match(/\/files\/([^/?]+)/)?.[1];
      const source = files.get(id);
      if (url.endsWith("/copy")) {
        const meta = JSON.parse(options.payload);
        const copy = file(meta.name, source.getMimeType(), folders.get(meta.parents[0]), meta.description, source.bytes);
        return reply(200, JSON.stringify({ id: copy.getId() }));
      }
      if (!source || source.getId() === unavailable) return reply(404);
      const [from, to] = options.headers.Range.match(/\d+/g).map(Number);
      return reply(206, source.bytes.subarray(from, to + 1));
    },
  },
});
for (const name of ["Code.gs", "Reconciliation.gs"]) {
  runInContext(readFileSync(new URL("../scripts/private-office/" + name, import.meta.url), "utf8"), vm, { filename: name });
}

export async function googleFixture(month) {
  let dropSaveResponse = true;
  const records = [
    ["COMM100", "Sansiri", "03", "97000", "3000"],
    ["INV200", "Origin", "04", "30000", "0"],
    ["INV201", "Origin", "04", "80000", "0"],
    ["PROSPER100", "Prosper Hospitality Co., Ltd.", "07", "78000", "0"],
    ["PROSPER200", "Prosper Hospitality Co., Ltd.", "08", "42000", "0"],
  ];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    res.setHeader("Content-Type", "application/json");
    try {
      const event = { postData: { contents: Buffer.concat(chunks).toString() } };
      const { payload } = JSON.parse(event.postData.contents);
      if (req.url === "/google") {
        const result = vm.doPost(event);
        if (payload.op === "reconSave" && dropSaveResponse && !JSON.parse(result).error) {
          dropSaveResponse = false;
          res.destroy();
          return;
        }
        res.end(result);
      } else if (payload?.action === "ledger") {
        res.end(JSON.stringify({ ledger: { postedIds: [], invoices: records.map(([reference, customer, day, expected, withholding]) =>
          ({ reference, customer, expected, withholding, received: "0", date: month + "-" + day })) } }));
      } else if (payload?.action === "reconciliationExpenses") {
        res.end(JSON.stringify({ expenses: [{ rowNumber: 8, payer: "Amit", date: month + "-06", currency: "THB", amount: 50,
          vendor: "Contractor", purpose: "Villa pump", evidenceUrl: "https://drive.google.com/file/d/" + existingBill.getId() + "/view" }] }));
      } else res.end(JSON.stringify({ rows: [], records: [], recent: [] }));
    } catch (err) {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: String(err) }));
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return {
    url: "http://127.0.0.1:" + server.address().port,
    close: () => server.close(),
    makeUnavailable(evidenceId) { unavailable = evidenceId; },
    setContentShared(value) { contentShared = value; },
    data: () => vm.reconLoad(tabs.get("Recon " + month)),
    files: () => [...files.values()],
  };
}
