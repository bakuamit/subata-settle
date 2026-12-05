import { banks, balanceIssues, cents, formatDMY, openItems, remaining, totals, type Evidence, type Month, type BankRow } from "./model";

const amount = (value: string) => value ? (cents(value, true) ?? 0) / 100 : null;
const safeName = (name: string) => name.replace(/[^\p{L}\p{N} ._()-]/gu, "_").replace(/^\.+/, "").slice(0, 130) || "document";
type ReadFile = (file: Evidence) => Promise<Uint8Array<ArrayBuffer>>;

export async function accountantPack(month: string, data: Month, read: ReadFile) {
  const [{ default: ExcelJS }, { zipSync }] = await Promise.all([import("exceljs"), import("fflate")]);
  const book = new ExcelJS.Workbook();
  const files: Record<string, Uint8Array> = {};
  const retrieved = new Map<string, { path: string; error: string }>();
  const rows = data.rows.filter(row => row.reviewed);
  const manifest: (string | null)[][] = [];
  let byteCount = 0;
  async function include(file: Evidence, folder: string, links: string, role: string) {
    let item = retrieved.get(file.id);
    if (!item) {
      const path = `${folder}/${file.id}-${safeName(file.name)}`;
      try {
        if (byteCount + file.size > 250 * 1024 * 1024) throw Error("Pack reached its 250 MB evidence limit.");
        const bytes = await read(file);
        if (bytes.length !== file.size) throw Error("File size changed or the download was incomplete.");
        files[path] = bytes;
        byteCount += bytes.length;
        item = { path, error: "" };
      } catch (error) {
        item = { path: "", error: error instanceof Error ? error.message : "Could not retrieve evidence." };
      }
      retrieved.set(file.id, item);
    }
    manifest.push([links, role, file.id, file.name, item.path, item.error]);
  }
  for (const statement of data.statements) {
    const ids = data.rows.filter(row => row.source === statement.key).map(row => row.id);
    if (!statement.evidence) manifest.push([ids.join(", "), statement.bank + " statement", statement.key, "", "", "Source not saved"]);
    else {
      await include(statement.evidence, "Bank statements/" + statement.bank, ids[0] ?? "", "Original bank source");
      const record = manifest.at(-1);
      for (const id of ids.slice(1)) manifest.push([id, ...record.slice(1)]);
    }
  }
  for (const row of data.rows) {
    for (const doc of (row.match ?? row.draftMatch)?.documents ?? []) {
      await include(doc.file, "Supporting documents", row.id, doc.role);
    }
  }
  function sheet(name: string, headings: string[], records: unknown[][], moneyCols: number[] = []) {
    const tab = book.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
    tab.addRow(headings);
    tab.addRows(records);
    tab.autoFilter = { from: "A1", to: tab.getRow(1).getCell(headings.length).address };
    tab.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    tab.getRow(1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF154044" } };
    headings.forEach((heading, index) => { tab.getColumn(index + 1).width = Math.max(19, heading.length + 3); });
    moneyCols.forEach(col => { tab.getColumn(col).numFmt = '#,##0.00;[Red](#,##0.00)'; });
    return tab;
  }
  sheet("Month summary", ["Account", "Coverage", "Opening THB", "Closing THB", "Debit THB", "Credit THB",
    "Confirmed income THB", "Confirmed expense THB", "Transfer movements THB", "Unmatched movements THB", "Balance checks", "Month status"],
  ([...banks, "Both"] as const).map(bank => {
    const account = bank === "Both" ? undefined : data.accounts[bank];
    const sum = totals(data, bank === "Both" ? undefined : bank);
    return [bank, account?.inactive ? "No activity" : account?.verified ? "Verified by user" : account ? "Unverified" : month,
      account ? amount(account.opening) : null, account ? amount(account.closing) : null, sum.debit / 100, sum.credit / 100,
      sum.income / 100, sum.expense / 100, sum.transfers / 100, sum.unmatched / 100,
      bank === "Both" ? "" : balanceIssues(data, bank).join(" | "), data.closed ? "Closed" : "Draft"];
  }), [3, 4, 5, 6, 7, 8, 9, 10]);
  const fields = ["Transaction ID", "Bank", "Date", "Description", "Reference", "Debit THB", "Credit THB",
    "Balance THB", "Source ID", "Status", "Category", "Peer ID", "Note", "Remaining THB"];
  const values = (row: BankRow) => [row.id, row.bank, formatDMY(row.date), row.description, row.reference,
    row.reviewed ? amount(row.debit) : row.debit, row.reviewed ? amount(row.credit) : row.credit,
    row.reviewed ? amount(row.balance) : row.balance, row.source, !row.reviewed ? "Review" : row.match ? "Confirmed" : "Open",
    row.match?.category, row.match?.peer, (row.match ?? row.draftMatch)?.note,
    row.match?.allocations.length ? remaining(row, row.match) / 100 : null];
  for (const bank of banks) sheet(bank, fields, rows.filter(r => r.bank === bank).map(values), [6, 7, 8, 14]);
  sheet("Unreviewed source rows", fields, data.rows.filter(r => !r.reviewed).map(values));
  sheet("Allocations", ["Transaction ID", "Record reference", "Record type", "Cash THB", "Withholding THB", "Certificate"],
    rows.flatMap(row => (row.match?.allocations ?? []).map(a => [
      row.id, a.ref, a.kind, a.amount / 100, a.withholding / 100,
      a.withholding ? a.certified || row.match.documents.some(d => d.role === "Withholding certificate") ? "Recorded" : "Pending" : "",
    ])), [4, 5]);
  sheet("Open items", ["Transaction ID", "Bank", "Date", "Issue"], openItems(data).map(({ row, issue }) => [row.id, row.bank, formatDMY(row.date), issue]));
  const evidenceHeaders = ["Transaction ID", "Role", "File ID", "Filename", "Path in pack", "Retrieval issue"];
  sheet("Evidence", evidenceHeaders, manifest);
  sheet("Unavailable evidence", evidenceHeaders, manifest.filter(record => record[5]));
  files[`Reconciliation-${month}.xlsx`] = new Uint8Array(await book.xlsx.writeBuffer());
  return { zip: zipSync(files, { level: 0 }), missing: manifest.filter(record => record[5]).length };
}
