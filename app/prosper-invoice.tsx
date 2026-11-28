"use client";

import { useState, useTransition, type ReactNode } from "react";
import { approveInvoice } from "./history-actions";
import { DirectorStamp } from "./stamp";
import Image from "next/image";
import { formatAmount, parseAmount, vatRate } from "./amounts";
import { InvoiceAmountInWords, InvoicePaymentDetails } from "./invoice-details";
import { calculateProsperInvoice, prosperPeriod, prosperShare, type ProsperAmountBasis } from "./prosper-amounts";
import { formatInvoiceDate } from "./invoice-format";
import { syncInvoice } from "./sheets-sync";
import { saveToInvoiceHistory } from "./invoice-history-panel";
import type { ProsperCopy } from "./history-types";
import styles from "./preview.module.css";

const agreement = "Property Management Agreement dated 01-Jan-2026";
const email = "enquiry@subatavillas.com";
const vatLabel = "ภาษีมูลค่าเพิ่ม / VAT " + vatRate + "%";

export function ProsperInvoice({ developerField, invoiceDate, draftId, bankAccount, canSync, initialCopy }: {
  developerField: ReactNode;
  invoiceDate: string;
  draftId: string;
  bankAccount: string;
  canSync: boolean;
  initialCopy?: ProsperCopy;
}) {
  const [date, setDate] = useState(initialCopy?.date ?? invoiceDate);
  const [period, setPeriod] = useState(() => initialCopy?.period ?? prosperPeriod(invoiceDate));
  const [amountText, setAmountText] = useState(initialCopy?.amountText ?? "");
  const [basis, setBasis] = useState<ProsperAmountBasis>(initialCopy?.basis ?? "owner-inclusive");
  const [receivedOn,setReceivedOn] = useState(initialCopy?.receivedOn || "");
  const [confirmed, setConfirmed] = useState(false);
  const [syncing, startSync] = useTransition();
  const [saved, setSaved] = useState<{ invoiceNo?: string; error?: string }>({ invoiceNo: initialCopy?.invoiceNo });
  const [historyStatus, setHistoryStatus] = useState("");
  const invoiceNo = saved.invoiceNo;
  const amount = parseAmount(amountText);
  const invoice = calculateProsperInvoice(amount, basis);
  const validPeriod = Boolean(period.start && period.end && period.start <= period.end);
  const description = "Owner’s " + prosperShare + "% Revenue Share under Property Management Agreement";
  const periodText = validPeriod
    ? formatInvoiceDate(period.start) + " to " + formatInvoiceDate(period.end)
    : "";
  const canPrint = Boolean(date && validPeriod && invoice.gross > BigInt(0));

  function prosperCopy(number = invoiceNo): ProsperCopy {
    return { id: draftId, invoiceNo: number, series: "prosper", date, period, amountText, basis, receivedOn };
  }

  function storeDraft(print = false) {
    startSync(async () => {
      try {
        setHistoryStatus(await saveToInvoiceHistory(prosperCopy()));
        if (print) window.print();
      } catch (error) {
        setHistoryStatus(error instanceof Error ? error.message : "Could not save this invoice.");
      }
    });
  }

  function saveInvoice() {
    startSync(async()=>{const r=await approveInvoice(prosperCopy(),confirmed);setSaved(r);});
  }

  return (
    <div className={styles.workspace}>
      <section className={styles.editor}>
        <h1>Subata Settle</h1>
        <p>Prosper’s twice-monthly villa revenue share</p>
        <fieldset disabled={Boolean(invoiceNo) || syncing} className={styles.fields}>
          {developerField}
          <label>Invoice date
            <input type="date" value={date} onChange={(event) => setDate(event.target.value)} />
          </label>
          <label>Invoice Number<input readOnly value={invoiceNo ?? "Assigned when issued"} /></label>
          <label>Period start
            <input type="date" value={period.start} onChange={(event) => {
              const start = event.target.value;
              setPeriod((current) => ({ ...current, start }));
            }} />
          </label>
          <label>Period end
            <input type="date" min={period.start} value={period.end} onChange={(event) => {
              const end = event.target.value;
              setPeriod((current) => ({ ...current, end }));
            }} />
          </label>
          <label>Amount basis
            <select value={basis} onChange={(event) => setBasis(event.target.value as ProsperAmountBasis)}>
              <option value="owner-inclusive">Owner’s 78% share, including VAT</option>
              <option value="owner-exclusive">Owner’s 78% share, before VAT</option>
              <option value="revenue-before-split">Gross revenue before split, VAT included in owner’s share</option>
            </select>
          </label>
          <label>Statement amount (THB)
            <input inputMode="decimal" value={amountText} aria-invalid={Boolean(amountText && amount === null)}
              onChange={(event) => setAmountText(event.target.value)} />
          </label>
        </fieldset>
        {!validPeriod && <p role="alert">Enter a valid period start and end date.</p>}
        {amountText && amount === null && <p role="alert">Enter a THB amount with up to two decimal places.</p>}
        <div id="prosper-stamp-editor"/><div className={styles.actions}>
          {!invoiceNo && <button type="button" disabled={syncing} onClick={() => storeDraft()}>Save Draft</button>}
          {invoiceNo && <button type="button" disabled={!canPrint || syncing} onClick={() => window.print()}>
            Print invoice / Save as PDF
          </button>}
          {canSync && !invoiceNo && (
            <>
              <label>Bank receipt date<input type="date" max={invoiceDate} value={receivedOn} onChange={e=>setReceivedOn(e.target.value)}/></label>
              <label><input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
                {" "}Prosper payment received</label>
              <button type="button" disabled={!canPrint || !receivedOn || receivedOn>invoiceDate || !confirmed || syncing} onClick={saveInvoice}>Approve tax invoice / receipt</button>
            </>
          )}
          {invoiceNo && <button type="button" onClick={() => window.location.reload()}>Start a new invoice</button>}
        </div>
        {!canSync && <p>Connect Sales Master to issue numbered invoices. You can still save drafts.</p>}
        {saved.error && <p role="alert">{saved.error}</p>}
        {historyStatus && <p role="status">{historyStatus}</p>}
      </section>

      <article className={invoiceNo ? styles.invoice : styles.invoice + " " + styles.draftPreview} aria-label="Prosper tax invoice and receipt draft">
        <header className={styles.invoiceHeader}>
          <div>
            <Image src="/subata-holdings-invoice.svg" alt="Subata Holdings" width={88} height={88} unoptimized />
            <p><strong>บริษัท ซูบาต้า โฮลดิ้ง จำกัด / Subata Holdings Co., Ltd.</strong></p>
            <p>สำนักงานใหญ่ / Head Office (00000)</p>
            <p>80 Moo 11, Thepkrasattri, Thalang, Phuket 83110, Thailand</p>
            <p>เลขประจำตัวผู้เสียภาษี / Tax ID 0105565188996</p>
            <p>+66 (0) 657 311 044 · {email}</p>
          </div>
          <div>
            <h2>ใบกำกับภาษี / ใบเสร็จรับเงิน</h2>
            <p><strong>Tax Invoice / Receipt</strong></p>
            {!invoiceNo && <p>ฉบับร่าง / Draft</p>}
            <p><strong>เลขที่ใบแจ้งหนี้ / Invoice Number</strong> {invoiceNo ?? "Pending issue"}</p>
            <p><strong>วันที่ / Date</strong> {formatInvoiceDate(date)}</p>
          </div>
        </header>
        <div className={`${styles.invoiceParties} ${styles.customerDetails}`}>
          <div>
            <h3>ลูกค้า / Bill to</h3>
            <p className={styles.customerName}>Prosper Hospitality Co., Ltd.</p>
            <p>101/55 Moo 1, Paklok, Thalang, Phuket 83110, Thailand</p>
            <p><strong>เลขประจำตัวผู้เสียภาษี / Tax ID</strong> 0835565013871</p>
            <p>สำนักงานใหญ่ / Head Office (00000)</p>
            <p>+66 65 446 9455</p>
          </div>
          <div><p><strong>อ้างอิง / Reference</strong> {agreement}</p></div>
        </div>
        <div className={styles.tableWrap}>
          <table>
            <thead><tr>
              <th scope="col">ลำดับ<small>No.</small></th>
              <th scope="col">รายการ<small>Description</small></th>
              <th scope="col">จำนวน<small>Quantity</small></th>
              <th scope="col">ราคาต่อหน่วย<small>Unit price (THB)</small></th>
              <th scope="col">จำนวนเงิน<small>Amount (THB)</small></th>
            </tr></thead>
            <tbody><tr>
              <td>1</td><th scope="row">{description}{periodText && " for the period " + periodText}</th><td>1</td>
              <td>{formatAmount(invoice.subtotal)}</td><td>{formatAmount(invoice.subtotal)}</td>
            </tr></tbody>
          </table>
        </div>
        <div className={styles.invoiceParties}>
          <InvoicePaymentDetails bank="Bangkok Bank" accountNumber={bankAccount} />
          <div>
            <dl aria-label="Tax and payment summary">
              <div><dt>รวมเงิน / Subtotal</dt><dd>{formatAmount(invoice.subtotal)}</dd></div>
              <div><dt>{vatLabel}</dt><dd>{formatAmount(invoice.vat)}</dd></div>
              <div><dt>ยอดรวมทั้งสิ้น / Grand total</dt><dd>{formatAmount(invoice.gross)}</dd></div>
            </dl>
          </div>
        </div>
        <InvoiceAmountInWords amount={invoice.gross} />
        <footer className={`${styles.invoiceFooter} ${styles.signatureOnly}`}>
          <DirectorStamp editorId="prosper-stamp-editor"/>
        </footer>
      </article>
    </div>
  );
}
