import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { chromium } from "playwright";
import ExcelJS from "exceljs";
import { unzipSync } from "fflate";
import { googleFixture, secret } from "./reconciliation-google.mjs";

const today = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Bangkok" }).format(new Date());
const previous = new Date(today + "T00:00:00Z");
previous.setUTCDate(0);
const month = previous.toISOString().slice(0, 7);
const date = day => month + "-" + day;
const temp = await mkdtemp(join(tmpdir(), "settle-reconciliation-test-"));
const google = await googleFixture(month);
const portProbe = createServer();
await new Promise(resolve => portProbe.listen(0, "127.0.0.1", resolve));
const port = portProbe.address().port;
await new Promise(resolve => portProbe.close(resolve));
const origin = `http://localhost:${port}`;
const password = "synthetic-preview-password";
const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-H", "127.0.0.1", "-p", String(port)], {
  env: {
    ...process.env, SETTLE_ACCESS_PASSWORD: password, SETTLE_RECON_SECRET: secret, SETTLE_RECON_URL: google.url + "/google",
    SETTLE_BOOKS_URL: google.url, SETTLE_OFFICE_SECRET: secret, SETTLE_SHEETS_URL: google.url, SETTLE_SHEETS_SECRET: secret,
    FINANCE_SHEETS_URL: google.url, FINANCE_SHEETS_SECRET: secret,
  },
  stdio: "inherit",
});

let browser;
try {
  for (let tries = 0; ; tries++) {
    try { if ((await fetch(origin)).ok) break; } catch {}
    assert(tries < 70, "Production build failed to start. Run npm run build first.");
    await new Promise(resolve => setTimeout(resolve, 200));
  }
  const locked = await fetch(origin + "/api/reconciliation", {
    method: "POST", headers: { Origin: origin }, body: JSON.stringify({ op: "reconLoad", month }),
  });
  assert.equal(locked.status, 403);
  browser = await chromium.launch({
    executablePath: process.env.RECON_CHROMIUM || undefined, headless: true, args: ["--no-sandbox"],
  });
  const context = await browser.newContext({ acceptDownloads: true, permissions: ["clipboard-read", "clipboard-write"] });
  const page = await context.newPage();
  page.setDefaultTimeout(25000);
  page.on("dialog", dialog => dialog.accept());
  const button = (name, area = page) => area.getByRole("button", { name, exact: true });
  const status = text => page.getByRole("status").filter({ hasText: text }).waitFor();
  const reviewRows = () => page.getByRole("table").first().locator("tbody tr");
  async function login() {
    await page.goto(origin);
    await page.getByLabel("Workspace password").fill(password);
    await button("Unlock Portal").click();
    await button("Bank Reconciliation").first().click();
  }
  async function paste(bank, lines) {
    const area = page.getByRole("region", { name: `Paste screenshots for ${bank}` });
    await page.evaluate(async lines => {
      const canvas = document.createElement("canvas");
      canvas.width = 1850;
      canvas.height = 105 + lines.length * 58;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "black";
      ctx.font = "34px monospace";
      ctx.fillText("Synthetic statement    Date / detail / debit / credit / balance", 25, 48);
      lines.forEach((line, index) => ctx.fillText(line, 25, 100 + index * 58));
      const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    }, lines);
    await area.focus();
    await page.keyboard.press("Control+v");
  }

  await login();
  await status("Ready for bank statements");
  assert.equal(await page.getByLabel("Statement month").inputValue(), month);
  const csrf = await page.evaluate(async month => {
    // Browser sets Origin itself. A non-page client that omits it is tested separately below.
    return (await fetch("/api/reconciliation", { method: "POST", body: JSON.stringify({ op: "reconLoad", month }) })).status;
  }, month);
  assert.equal(csrf, 200);
  google.setContentShared(true);
  assert.equal(await page.evaluate(async month => {
    const r = await fetch("/api/reconciliation", { method: "POST", body: JSON.stringify({ op: "reconLoad", month }) });
    return (await r.json()).error;
  }, month), "The reconciliation folder must grant content access only to its owner.");
  google.setContentShared(false);
  const cookie = (await context.cookies()).map(item => item.name + "=" + item.value).join("; ");
  const badOrigin = await fetch(origin + "/api/reconciliation", {
    method: "POST", headers: { Cookie: cookie, Origin: "https://example.invalid" }, body: JSON.stringify({ op: "reconLoad", month }),
  });
  assert.equal(badOrigin.status, 403);

  const bbl = page.getByRole("region", { name: "Bangkok Bank (BBL)", exact: true });
  const uob = page.getByRole("region", { name: "UOB", exact: true });
  const transferOut = `${date("05")} UOB transfer 200.00 - 2220.00`;
  const fee1 = `${date("06")} Bank fee 5.00 - 2215.00`;
  const fee2 = `${date("06")} Bank fee 5.00 - 2210.00`;
  await paste("Bangkok Bank (BBL)", [
    `${date("03")} Sansiri COMM100 - 970.00 1970.00`,
    `${date("04")} Split INV200 - 450.00 2420.00`, transferOut, fee1, fee2,
  ]);
  await bbl.getByRole("img").first().waitFor();
  await paste("Bangkok Bank (BBL)", [transferOut]);
  await bbl.getByRole("img").nth(1).waitFor();
  await paste("UOB", [
    `${date("05")} BBL transfer - 200.00 1200.00`,
    `${date("06")} Contractor 50.00 - 1150.00`,
    `${date("07")} Prosper - 780.00 1930.00`,
  ]);
  await uob.getByRole("img").first().waitFor();
  // Replacement uses file upload, while the original screenshot path above uses the system clipboard.
  const replacement = await page.evaluate(async () => Array.from(new Uint8Array(await (await (await navigator.clipboard.read())[0].getType("image/png")).arrayBuffer())));
  await uob.getByLabel("Replace", { exact: true }).setInputFiles({ name: "uob-synthetic.png", mimeType: "image/png", buffer: Buffer.from(replacement) });
  await uob.getByText("uob-synthetic.png", { exact: true }).waitFor();
  await button("Read with OCR", bbl).first().click();
  await status("5 OCR proposals");
  assert.equal(await reviewRows().count(), 5);
  // Validate displayed extraction and manually correct the description and reference.
  assert.equal(await reviewRows().first().getByLabel("credit", { exact: true }).inputValue(), "970.00");
  await reviewRows().first().getByLabel("Description", { exact: true }).fill("Sansiri commission");
  await reviewRows().first().getByLabel("Bank reference", { exact: true }).fill("COMM100");
  await button("Bank sources").click();
  await button("Read with OCR", bbl).nth(1).click();
  await status("1 OCR proposals");
  assert.equal(await page.getByText("Possible overlap across screenshots", { exact: true }).count(), 2);
  await button("Remove bank row", reviewRows().last()).click();
  assert.equal(await page.getByText("Possible overlap across screenshots", { exact: true }).count(), 0);
  await button("Bank sources").click();
  await button("Read with OCR", uob).click();
  await status("3 OCR proposals");
  assert.equal(await reviewRows().count(), 8);
  assert.equal(await button("Open line").count(), 0);
  for (const row of await reviewRows().all()) await button("Confirm bank row", row).click();
  await button("Correct", reviewRows().nth(6)).click();
  await reviewRows().nth(6).getByLabel("Description", { exact: true }).fill("Contractor villa pump");
  await button("Confirm bank row", reviewRows().nth(6)).click();

  await button("Bank sources").click();
  for (const [section, end] of [[bbl, "2210"], [uob, "1930"]]) {
    await section.getByLabel("Opening balance").fill("1000");
    await section.getByLabel("Closing balance").fill(end);
    await section.getByText("Full-month coverage needs verification before closing.").waitFor();
    await section.getByLabel("I checked the statement covers the entire month").check();
  }
  await button("Reconcile").click();
  const bankLine = description => page.getByRole("table").first().locator("tbody tr").filter({ hasText: description });
  const choose = async description => {
    await button("Open line", bankLine(description).first()).click();
  };
  // Auto-reconcile automatically matches known invoices (including WHT), expenses, transfers, and bank fees
  await status("Auto-matched");
  assert.match(await bankLine("Sansiri commission").innerText(), /Matched · Developer commission/);
  await page.getByText("Withholding certificate pending", { exact: true }).waitFor();
  assert.match(await bankLine("UOB transfer").innerText(), /Matched · Transfer/);
  assert.match(await bankLine("BBL transfer").innerText(), /Matched · Transfer/);
  assert.match(await bankLine("Bank fee").first().innerText(), /Matched · Bank fee/);

  // Manual split allocation across two invoices for Split INV200 (unmatched because it spans 2 invoices)
  await choose("Split INV200");
  await page.getByLabel("Search invoices").fill("INV200");
  await button("Allocate").click();
  await page.getByLabel("Search invoices").fill("INV201");
  await button("Allocate").click();
  assert.equal(await page.getByLabel("Cash for INV200").inputValue(), "300.00");
  assert.equal(await page.getByLabel("Cash for INV201").inputValue(), "150.00");
  await page.getByText("THB 650.00", { exact: true }).waitFor();
  await button("Confirm reconciliation").click();

  // Edit auto-matched Contractor line to add note and copy linked Drive evidence
  await choose("Contractor villa pump");
  await button("Edit confirmed match").click();
  await page.getByLabel("Explanation or business purpose").fill("Ekam villa pump");
  await button("Copy linked evidence").click();
  await status("Evidence copied to Drive");
  await button("Confirm reconciliation").click();

  // Edit auto-matched Prosper line to upload payout statement PDF evidence
  await choose("Prosper");
  await button("Edit confirmed match").click();
  await page.getByText(/78% owner share/).first().waitFor();
  await page.getByLabel("Upload evidence").setInputFiles({
    name: "synthetic-prosper.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF"),
  });
  await status("Evidence copied to Drive");
  await button("Confirm reconciliation").click();

  await button("Save draft to Google").click();
  await page.getByRole("alert").getByText("Google did not confirm the operation.", { exact: false }).waitFor();
  assert.equal(google.data().version, 1);
  await button("Retry Google save").click();
  await status("Draft saved in Google · revision 1.");
  assert.equal(google.data().data.rows.length, 8);
  assert.equal(google.files().filter(file => file.getMimeType() === "image/png").length, 3);

  const idList = google.data().data.rows.map(row => row.id);
  await page.reload();
  await button("Bank Reconciliation").first().click();
  await status("Loaded Google revision 1");
  assert.equal(await bbl.getByText("Saved to Drive", { exact: true }).count(), 2);
  assert.equal(await uob.getByText("Saved to Drive", { exact: true }).count(), 1);
  await button("View original", uob).click();
  await page.getByRole("img", { name: "uob-synthetic.png", exact: true }).waitFor();
  await button("Close month").click();
  await status("Month closed in Google · revision 2.");
  assert.deepEqual(Array.from(google.data().data.rows, row => row.id), Array.from(idList));

  // Inspect the actual file the browser downloaded, with an intentionally inaccessible Drive file.
  google.makeUnavailable(google.data().data.rows.find(row => row.match?.category === "Prosper payout").match.documents[0].file.id);
  const outgoing = page.waitForEvent("download");
  await button("Download accountant pack").click();
  const download = await outgoing;
  assert.equal(download.suggestedFilename(), `Subata-Reconciliation-${month}.zip`);
  const zipPath = join(temp, "accountant-pack.zip");
  await download.saveAs(zipPath);
  const packed = unzipSync(await readFile(zipPath));
  assert.equal(Object.keys(packed).filter(name => name.startsWith("Bank statements/")).length, 3);
  assert.equal(Object.keys(packed).filter(name => name.startsWith("Supporting documents/")).length, 1);
  const excel = new ExcelJS.Workbook();
  await excel.xlsx.load(packed[`Reconciliation-${month}.xlsx`]);
  assert.equal(excel.getWorksheet("BBL").rowCount, 6);
  assert.equal(excel.getWorksheet("UOB").rowCount, 4);
  assert.equal(excel.getWorksheet("Allocations").getCell("E2").value, 30);
  assert.equal(excel.getWorksheet("Open items").getCell("D2").value, "Withholding certificate pending");
  assert.equal(excel.getWorksheet("Unavailable evidence").getCell("D2").value, "synthetic-prosper.pdf");
  assert.equal(excel.getWorksheet("Month summary").getCell("G4").value, 2200);
  assert.equal(excel.getWorksheet("Month summary").getCell("H4").value, 60);
  assert.equal(excel.getWorksheet("Month summary").getCell("I4").value, 400);
  assert.equal(excel.getWorksheet("Evidence").getCell("A2").value, idList[0]);

  await button("Reopen month").click();
  await status("Draft saved in Google · revision 3.");
  const staleResult = await page.evaluate(async ({ month, data }) => {
    const response = await fetch("/api/reconciliation", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ op: "reconSave", month, data, version: 1, key: crypto.randomUUID() }),
    });
    return response.status;
  }, { month, data: google.data().data });
  assert.equal(staleResult, 409);

  const alt = new Date(previous);
  alt.setUTCDate(0);
  const altMonth = alt.toISOString().slice(0, 7);
  await page.getByLabel("Statement month").fill(altMonth);
  await status("Ready for bank statements");
  await page.getByLabel("Upload screenshot, PDF, CSV or Excel for BBL").setInputFiles({
    name: "synthetic.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      `Date,Description,Debit,Credit,Balance\n` +
      `${altMonth}-01,CSV fee,5,,995\n` +
      `${altMonth}-03,Transfer to Amit,150,,845\n` +
      `${altMonth}-04,Prosper transfer,,420,1265`
    ),
  });
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet("Statement").addRows([
    ["Date", "Description", "Debit", "Credit", "Balance"], [new Date(altMonth + "-02"), "Excel deposit", null, 10, 1010],
  ]);
  await page.getByLabel("Upload screenshot, PDF, CSV or Excel for UOB").setInputFiles({
    name: "synthetic.xlsx", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buffer: Buffer.from(await workbook.xlsx.writeBuffer()),
  });
  await button("Review").click();
  assert.equal(await reviewRows().count(), 4);
  assert.equal(await reviewRows().nth(3).getByLabel("Transaction date").inputValue(), altMonth + "-02");
  await button("Bank sources").click();
  await button("Remove", uob).click();
  await uob.getByLabel("No activity this month").check();
  await button("Reconcile").click();
  await page.getByText(/Subata Settle invoices ready for matching.*PROSPER100.*PROSPER200/).waitFor();
  assert.match(await bankLine("Prosper transfer").innerText(), /Matched · Prosper payout/);
  await choose("Transfer to Amit");
  await page.getByLabel("Transaction type").selectOption("Bank Loan Return to Director");
  assert.match(await bankLine("Transfer to Amit").innerText(), /Matched · Bank Loan Return to Director/);
  await page.getByText("Confirmed as Bank Loan Return to Director — no supporting evidence required.", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("Upload evidence").count(), 0);
  assert.equal(await page.getByRole("table").last().locator("tbody tr").filter({ hasText: "Transfer to Amit" }).count(), 0);
  console.log("PASS: clipboard paste, image replacement, OCR, overlap and repeat preservation, manual correction, coverage, withholding, split and partial invoice, transfer, expense, multi-Prosper auto-match, Bank Loan Return to Director (evidence-free), optimistic retry, reload, CSV/XLSX, no activity and inspection of the exported Excel/ZIP.");
} finally {
  if (browser) await browser.close();
  if (app.exitCode === null) {
    const exited = once(app, "exit");
    app.kill();
    await exited;
  }
  google.close();
  await rm(temp, { recursive: true, force: true });
}
