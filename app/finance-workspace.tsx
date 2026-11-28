"use client";

import { useEffect, useState, useTransition } from "react";
import type { FormEvent } from "react";
import { InvoicePreview } from "./invoice-preview";
import { LedgerReport } from "./ledger-report";
import { SaleInput } from "./sale-input";
import type { SalesCopy } from "./history-types";
import { parseAmount } from "./amounts";
import { formatInvoiceDate } from "./invoice-format";
import { bookOverview, openEditableInvoices } from "./history-actions";
import type { EditableInvoice } from "./history-types";
import { savedOnDevice } from "./invoice-history-panel";
import { buildLedger, money } from "./finance-model";
import type { BankPayment, FinanceRecord, LedgerRow, MasterLedger } from "./finance-model";
import { loadFinanceRecords, prepareEvidence, saveFinanceRecord } from "./finance-storage";
import { getSalesMasterLedger, getTaxSummary, syncReceipt } from "./sheets-sync";
import { InvoiceTaxes } from "./invoice-taxes";
import type { BookRow } from "./books";
import type { TaxData } from "./tax-model";
import { PaymentReceipt } from "./payment-receipt";
import styles from "./preview.module.css";

const sheet = "https://docs.google.com/spreadsheets/d/1j_-TGhxNVz0RcGQngkIW_j2F96hRLMAZHqMu8_dtrmg/edit";
const tabs = [
  ["input", "Sale Input"],
  ["invoice", "Invoices"], ["receipt", "Receipts"], ["withholding", "Tax Summary"],
  ["bank", "Bank reconciliation"], ["ledger", "Ledger"], ["sales", "Sales Master"],
] as const;
type Tab = typeof tabs[number][0];

async function loadIssuedHistory() {
  const local = savedOnDevice().filter(copy => copy.issued);
  const records = new Map<string, EditableInvoice>();
  let shared = false;
  for (let i = 0; i < Math.max(1, local.length); i += 20) {
    const result = await openEditableInvoices(local.slice(i, i + 20), i === 0);
    shared = shared || result.shared;
    for (const record of result.records) if (record.invoiceNo) records.set(record.id, record);
  }
  return { records: [...records.values()], shared };
}

function draftEmail(email: string, subject: string, body: string) {
  return "mailto:" + encodeURIComponent(email) + "?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(body);
}

export function FinanceWorkspace({ draftId, today, canSync }: {
  draftId: string;
  today: string;
  canSync: boolean;
}) {
  const [active, setActive] = useState<Tab>("input");
  const [sale, setSale] = useState<SalesCopy>();
  const [records, setRecords] = useState<FinanceRecord[]>([]);
  const [master, setMaster] = useState<MasterLedger>();
  const [taxData, setTaxData] = useState<TaxData>();
  const [bookRows,setBookRows]=useState<BookRow[]>([]);
  const [paidDates,setPaidDates]=useState<Record<string,string>>({});
  const [masterMessage, setMasterMessage] = useState("");
  const [history, setHistory] = useState<EditableInvoice[]>([]);
  const [reference, selectReference] = useState("");
  const [paymentId, setPaymentId] = useState("");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [saving, startSaving] = useTransition();

  useEffect(() => {
    if (!active || active === "invoice" || active === "input") return;
    let mounted = true;
    async function load() {
      const [local, issued, remote, taxes, book] = await Promise.all([
        loadFinanceRecords(), loadIssuedHistory(), canSync ? getSalesMasterLedger() : undefined,
        active === "withholding" && canSync ? getTaxSummary() : undefined, bookOverview(),
      ]);
      if (!mounted) return;
      setTaxData(taxes?.taxData);
      if(book.error)throw Error(book.error);
      setBookRows(book.rows || []);setPaidDates(book.taxPayments || {});
      const all=new Map(local.map(item=>[item.id,item]));
      for(const r of book.rows || [])for(const payment of r.payments || [])if(!all.has(payment.id))
        all.set(payment.id,{kind:"payment",id:payment.id,date:payment.date,reference:r.number,amount:payment.amount,bankReference:payment.id.replace(/^payment:/,"")});
      setRecords([...all.values()]);
      setHistory(issued.records);
      setMaster(remote?.ledger);
      setMasterMessage(remote?.error ?? "");
    }
    setTaxData(undefined);
    setLoading(true);
    load().catch(error => { if (mounted) setMessage(error instanceof Error ? error.message : "Could not load the ledger."); })
      .finally(() => { if (mounted) setLoading(false); });
    return () => { mounted = false; };
  }, [active, canSync]);

  const ledger = buildLedger(history, records, master);
  const row = ledger.find(item => item.reference === reference) ?? ledger[0];
  const payment = row?.transactions.find(item => item.id === paymentId) ?? row?.transactions[0];
  function navigate(tab: Tab) {
    setMessage("");
    setActive(tab);
  }

  function persist(record: FinanceRecord, feedback: string) {
    startSaving(async () => {
      try {
        await saveFinanceRecord(record);
        setRecords(all => [...all, record]);
        setMessage(feedback);
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Could not save this record.");
      }
    });
  }

  function registerInvoice(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const ref = String(fields.get("reference") || "").trim().toUpperCase();
    const customer = String(fields.get("customer") || "").trim();
    const expected = parseAmount(String(fields.get("expected") || ""));
    const withholding = parseAmount(String(fields.get("withholding") || "0"));
    if (!ref || !customer || !expected || withholding === null || ledger.some(item => item.reference === ref)) {
      setMessage("Enter a new invoice reference, customer, expected bank amount and valid withholding amount.");
      return;
    }
    selectReference(ref);
    persist({
      kind: "invoice", id: "invoice:" + ref, reference: ref, customer, date: String(fields.get("date")),
      expected: expected.toString(), withholding: withholding.toString(), email: String(fields.get("email") || ""),
    }, "Invoice added to the ledger.");
  }

  function registerPayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!row) return;
    const fields = new FormData(event.currentTarget);
    const amount = parseAmount(String(fields.get("amount") || ""));
    const bankReference = String(fields.get("bankReference") || "").trim();
    const date = String(fields.get("date") || "");
    const file = fields.get("image");
    if (!amount || !bankReference || date > today) {
      setMessage("Enter the confirmed credit, bank reference and a payment date no later than today.");
      return;
    }
    if (records.some(p => p.kind === "payment" && p.bankReference.toUpperCase() === bankReference.toUpperCase())) {
      setMessage("This bank reference is already recorded.");
      return;
    }
    const target = row.reference;
    startSaving(async () => {
      try {
        const evidence = file instanceof File && file.size ? await prepareEvidence(file) : undefined;
        const item: BankPayment = {
          kind: "payment", id: "payment:" + bankReference.toUpperCase(), reference: target, amount: amount.toString(),
          date, bankReference, evidence, evidenceName: evidence && file instanceof File ? file.name : undefined,
        };
        await saveFinanceRecord(item);
        setRecords(all => [...all, item]);
        setPaymentId(item.id);
        if (canSync && (row.fromMaster || bookRows.some(r=>r.number===row.reference))) {
          await postConfirmedPayment(item, row.reference);
        } else setMessage("Payment saved on this browser.");
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Could not record this payment.");
      }
    });
  }

  function postPayment(item: BankPayment, invoice: LedgerRow) {
    startSaving(() => postConfirmedPayment(item, invoice.reference));
  }

  async function postConfirmedPayment(item: BankPayment, invoiceRef: string) {
      const result = await syncReceipt({
        requestId: item.id, invoiceNo: invoiceRef, date: item.date,
        amount: Number(BigInt(item.amount)) / 100, charges: 0,
      });
      if (result.received) {
        setMessage("Payment recorded.");
        const refreshed = await getSalesMasterLedger();
        if (refreshed.ledger) setMaster(refreshed.ledger);
        setMasterMessage(refreshed.error ?? "");
      } else setMessage("Payment saved on this browser. Retry recording the payment. " + (result.error || ""));
  }

  const invoicePicker = ledger.length > 0 && <label>Invoice
    <select value={row?.reference ?? ""} onChange={event => {
      selectReference(event.target.value);
      setPaymentId("");
      setEmail("");
    }}>
      {ledger.map(item => <option key={item.reference} value={item.reference}>{item.reference} · {item.customer}</option>)}
    </select>
  </label>;

  return <>
    <nav className={styles.financeNav} aria-label="Finance workspace">
      <h1>Subata Settle</h1>
      <div>{tabs.map(([id, label]) => <button key={id} type="button" disabled={saving}
        aria-pressed={active === id} onClick={() => navigate(id)}>{label}</button>)}</div>
    </nav>
    <div hidden={active !== "input"}><SaleInput onReview={copy => { setSale(copy); navigate("invoice"); }} /></div>
    <div className={styles.invoiceArea} hidden={active !== "invoice"}><InvoicePreview
      key={sale?.id || draftId} initialSale={sale} draftId={sale?.id || draftId} invoiceDate={today}
      bankAccount="795-169-806-0" prosperBankAccount="877-7-54176-7" canSync={canSync} /></div>
    {!active && <section className={styles.financePanel}>
      <h2>Finance workspace</h2><p>Choose a section above to issue an invoice, reconcile a bank credit, or review outstanding balances.</p>
    </section>}
    {active && active !== "invoice" && active !== "input" && <section className={styles.financePanel}>
      {active === "ledger" && <LedgerReport rows={ledger} loading={loading} warning={masterMessage || (!canSync ? "Sales Master is offline. This report uses available invoice records." : "")} />}
      <div className={styles.financeControls}>
        {loading && <p role="status">Loading saved records…</p>}
        {message && <p role="status">{message}</p>}
        {masterMessage && <p role="alert">Sales Master: {masterMessage}</p>}
        {active !== "sales" && <p>Bank records and screenshots are encrypted on this browser.</p>}

        {active === "ledger" && <>
          <details><summary>Add an existing invoice</summary>
            <form onSubmit={registerInvoice} className={styles.financeForm}>
              <label>Invoice reference<input name="reference" maxLength={100} required /></label>
              <label>Customer<input name="customer" maxLength={160} required /></label>
              <label>Invoice date<input type="date" name="date" defaultValue={today} required /></label>
              <label>Expected bank amount (THB)<input name="expected" inputMode="decimal" required /></label>
              <label>Withholding amount (THB)<input name="withholding" inputMode="decimal" placeholder="0" /></label>
              <label>Developer email<input name="email" type="email" /></label>
              <button type="submit" disabled={loading || saving}>Add to ledger</button>
            </form>
          </details>
        </>}

        {active === "bank" && <>
          <h2>Bank reconciliation</h2>
          {invoicePicker}
          {row ? <>
            {row.unposted > BigInt(0) && <p>Local bank credits awaiting posting: {money(row.unposted)}.</p>}
            <p>Expected {money(BigInt(row.expected))} · Received {money(row.received)} ·
              {" "}{row.balance === BigInt(0) ? "Matched" : (row.balance > BigInt(0) ? "Shortfall " : "Overpayment ") + money(row.balance > BigInt(0) ? row.balance : -row.balance)}</p>
            <form onSubmit={registerPayment} className={styles.financeForm}>
              <label>Bank screenshot<input name="image" type="file" accept="image/png,image/jpeg,image/webp" /></label>
              <label>Confirmed amount credited (THB)<input name="amount" inputMode="decimal" required /></label>
              <label>Payment date<input name="date" type="date" defaultValue={today} max={today} required /></label>
              <label>Unique bank reference<input name="bankReference" maxLength={100} required /></label>
              <button type="submit" disabled={loading || saving}>Save bank payment</button>
            </form>
            {row.transactions.map(item => <details key={item.id}>
              <summary>{formatInvoiceDate(item.date)} · {money(BigInt(item.amount))} · {item.bankReference}</summary>
              {item.evidence && <img src={item.evidence} alt="Saved bank transaction screenshot" className={styles.bankEvidence} />}
              {canSync && <button type="button" disabled={saving} onClick={() => postPayment(item, row)}>Confirm recorded payment</button>}
            </details>)}
          </> : <p>Add the invoice in Ledger before recording its payment.</p>}
        </>}

        {active === "receipt" && <>
          <h2>Receipts</h2>
          {invoicePicker}
          {row && payment ? <>
            <label>Payment<select value={payment.id} onChange={event => setPaymentId(event.target.value)}>
              {row.transactions.map(item => <option key={item.id} value={item.id}>{formatInvoiceDate(item.date)} · {money(BigInt(item.amount))}</option>)}
            </select></label>
            <label>Recipient email<input type="email" value={email || row.email} onChange={event => setEmail(event.target.value)} /></label>
            <button type="button" onClick={() => window.print()}>Print / Save receipt as PDF</button>
            <a href={draftEmail(email || row.email, "Payment receipt for " + row.reference,
              "Dear Accounts Team,\n\nWe acknowledge receipt of " + money(BigInt(payment.amount)) + " on " + formatInvoiceDate(payment.date) +
              " against invoice " + row.reference + ". Please find the receipt attached.\n\nBest regards,\nSubata Holdings Co., Ltd.")}>
              Open receipt email draft
            </a>
          </> : <p>Record a bank payment to create its receipt.</p>}
        </>}

        {active === "withholding" && <>
          {!loading && <InvoiceTaxes history={history} rows={bookRows} legacy={taxData} master={master} dates={paidDates} today={today}/>}
          <h3>Withholding certificates</h3>
          {invoicePicker}
          {row && BigInt(row.withholding) > BigInt(0) ? <>
            <p>Withholding on invoice {row.reference}: {money(BigInt(row.withholding))}. {row.certificateDate ? "Certificate received " + formatInvoiceDate(row.certificateDate) : "Certificate pending."}</p>
            <label>Developer email<input type="email" value={email || row.email} onChange={event => setEmail(event.target.value)} /></label>
            <a href={draftEmail(email || row.email, "Withholding tax certificate request | " + row.reference,
              "Dear Accounts Team,\n\nCould you please send the withholding tax certificate (Section 50 Bis) for invoice " +
              row.reference + "? The withholding shown on the invoice is " + money(BigInt(row.withholding)) +
              ". If the final amount withheld differs, please confirm it when you send the certificate.\n\nThank you,\nSubata Holdings Co., Ltd.")}>Open certificate chaser draft</a>
            {!row.certificateDate && <button type="button" disabled={loading || saving} onClick={() => persist({
              kind:"certificate", id:"certificate:" + row.reference, reference:row.reference, date:today,
            }, "Certificate marked received.")}>Mark certificate received</button>}
          </> : <p>Choose an invoice with withholding recorded.</p>}
        </>}

        {active === "sales" && <>
          <h2>Sales Master</h2>
          <p>{master ? "Connected to the historical Sales Master." : canSync ? "Checking the Sales Master connection." : "The Sheets connection is pending. You can open the workbook directly."}</p>
          <a href={sheet} target="_blank" rel="noreferrer">Open Sales Master Google Sheet</a>
        </>}
      </div>
      {active === "receipt" && row && payment && <PaymentReceipt row={row} payment={payment} />}
    </section>}
  </>;
}
