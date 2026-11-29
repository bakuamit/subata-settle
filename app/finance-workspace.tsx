"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import type { FormEvent } from "react";
import { InvoicePreview } from "./invoice-preview";
import { collectionRate, LedgerReport, ledgerTotals } from "./ledger-report";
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
import type { BookRow, BookStorage } from "./books";
import type { TaxData } from "./tax-model";
import { PaymentReceipt } from "./payment-receipt";
import styles from "./preview.module.css";

const sheet = "https://docs.google.com/spreadsheets/d/1j_-TGhxNVz0RcGQngkIW_j2F96hRLMAZHqMu8_dtrmg/edit";
const financeSheet = "https://docs.google.com/spreadsheets/d/1S2EmlZybCb4iNC5cTCFmsp7whUottIdcKIn2zsyo_2k/edit";
const expenseCategories = [
  "Marketing & Lead Gen",
  "Phuket Travel & Site Visits",
  "Accounting & Legal",
  "Buyer Cashback & Concessions",
  "Sub-Agent Payouts",
  "Software / Office / Admin",
];
const roadmap = [
  ["Business Expenses & P&L", "Track THB, INR and USD expenses and see operating profit."],
  ["Commission Pipeline & Milestones", "Track expected commissions from booking through handover."],
  ["Buyer Cashback & Sub-Agent Splits", "Track commitments, due dates and payouts per sale."],
  ["Monthly Accountant Export Pack", "Export invoices, receipts, expenses and tax records by month."],
];
const tabs = [
  ["overview", "Overview"],
  ["input", "Sale Input"],
  ["invoice", "Invoices"],
  ["collections", "Collections"],
  ["ledger", "Ledger"],
  ["withholding", "Tax Summary"],
  ["expenses", "Expenses"],

] as const;
type Tab = (typeof tabs)[number][0];
type CollectionView = "payment" | "receipt";

async function loadIssuedHistory() {
  const local = savedOnDevice().filter((copy) => copy.issued);
  const records = new Map<string, EditableInvoice>();
  let shared = false;
  let rows: BookRow[] = [];
  let taxPayments: Record<string, string> = {};
  let storage: BookStorage | undefined;

  for (let i = 0; i < Math.max(1, local.length); i += 20) {
    const result = await openEditableInvoices(local.slice(i, i + 20), i === 0);
    shared = shared || result.shared;
    if (i === 0) {
      rows = result.rows || [];
      taxPayments = result.taxPayments || {};
      storage = result.storage;
    }
    for (const record of result.records) if (record.invoiceNo) records.set(record.id, record);
  }
  return { records: [...records.values()], shared, rows, taxPayments, storage };
}

function draftEmail(email: string, subject: string, body: string) {
  return "mailto:" + encodeURIComponent(email) + "?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(body);
}

export function FinanceWorkspace({
  draftId,
  today,
  canSync,
}: {
  draftId: string;
  today: string;
  canSync: boolean;
}) {
  const [active, setActive] = useState<Tab>("overview");
  const [collectionView, setCollectionView] = useState<CollectionView>("payment");
  const [sale, setSale] = useState<SalesCopy>();
  const [records, setRecords] = useState<FinanceRecord[]>([]);
  const [master, setMaster] = useState<MasterLedger>();
  const [taxData, setTaxData] = useState<TaxData>();
  const [bookRows, setBookRows] = useState<BookRow[]>([]);
  const [paidDates, setPaidDates] = useState<Record<string, string>>({});
  const [adminOpen, setAdminOpen] = useState(false);
  const [storageInfo, setStorageInfo] = useState<BookStorage>();
  const [masterMessage, setMasterMessage] = useState("");
  const [history, setHistory] = useState<EditableInvoice[]>([]);
  const [reference, selectReference] = useState("");
  const [paymentId, setPaymentId] = useState("");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadedOnce, setLoadedOnce] = useState(false);
  const [saving, startSaving] = useTransition();

  const refreshAll = useCallback(
    async (includeTaxes = false) => {
      setLoading(true);
      setMessage("");
      try {
        const [local, issued, remote, taxes] = await Promise.all([
          loadFinanceRecords(),
          loadIssuedHistory(),
          canSync ? getSalesMasterLedger() : Promise.resolve(undefined),
          includeTaxes && canSync ? getTaxSummary() : Promise.resolve(undefined),
        ]);
        if (taxes?.taxData) setTaxData(taxes.taxData);
        setBookRows(issued.rows);
        setPaidDates(issued.taxPayments);
        setStorageInfo(issued.storage);
        const all = new Map(local.map((item) => [item.id, item]));
        for (const r of issued.rows) {
          for (const p of r.payments || []) {
            if (!all.has(p.id)) {
              all.set(p.id, {
                kind: "payment",
                id: p.id,
                date: p.date,
                reference: r.number.toUpperCase(),
                amount: p.amount,
                bankReference: p.id.replace(/^payment:/, ""),
              });
            }
          }
        }
        setRecords([...all.values()]);
        setHistory(issued.records);
        setMaster(remote?.ledger);
        setMasterMessage(remote?.error ?? "");
        setLoadedOnce(true);
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Could not load workspace records.");
      } finally {
        setLoading(false);
      }
    },
    [canSync]
  );

  useEffect(() => {
    if (!loadedOnce) {
      refreshAll(false);
    }
  }, [loadedOnce, refreshAll]);

  useEffect(() => {
    if (active === "withholding" && canSync && !taxData && loadedOnce) {
      getTaxSummary()
        .then((res) => {
          if (res?.taxData) setTaxData(res.taxData);
        })
        .catch(() => {});
    }
  }, [active, canSync, taxData, loadedOnce]);

  const ledger = buildLedger(history, records, master).map((item) => ({
    ...item,
    // The Sales Master balance already includes posted credits.
    received: item.received + item.unposted,
    balance: item.balance - item.unposted,
  }));
  const openInvoices = ledger.filter((item) => item.balance > 0);
  const pendingCertificates = ledger.filter((item) => BigInt(item.withholding) > 0 && !item.certificateDate);
  const { billed, received, outstanding } = ledgerTotals(ledger);
  const rate = collectionRate(received, billed);
  const recentCollections = records
    .filter((item): item is BankPayment => item.kind === "payment")
    .reverse()
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 4);

  const suggestedInvoice = active === "collections"
    ? collectionView === "payment"
      ? openInvoices[0]
      : ledger.find((item) => item.transactions.length > 0)
    : pendingCertificates[0];
  const row = ledger.find((item) => item.reference === reference) ?? suggestedInvoice ?? ledger[0];
  const payment = row?.transactions.find((item) => item.id === paymentId) ?? row?.transactions[0];

  function navigate(tab: Tab) {
    setMessage("");
    setActive(tab);
    window.scrollTo(0, 0);
    if (active === "invoice" && tab !== "invoice" && !loading) {
      void refreshAll(tab === "withholding");
    }
  }

  function jumpToPayment(invoiceRef = "") {
    selectReference(invoiceRef.toUpperCase());
    setPaymentId("");
    setEmail("");
    setCollectionView("payment");
    navigate("collections");
  }

  function persist(record: FinanceRecord, feedback: string) {
    startSaving(async () => {
      try {
        await saveFinanceRecord(record);
        setRecords((all) => [...all, record]);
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
    if (!ref || !customer || !expected || withholding === null || ledger.some((item) => item.reference === ref)) {
      setMessage("Enter a new invoice reference, customer, expected bank amount and valid withholding amount.");
      return;
    }
    selectReference(ref);
    persist(
      {
        kind: "invoice",
        id: "invoice:" + ref,
        reference: ref,
        customer,
        date: String(fields.get("date")),
        expected: expected.toString(),
        withholding: withholding.toString(),
        email: String(fields.get("email") || ""),
      },
      "Invoice added to the ledger."
    );
    event.currentTarget.reset();
  }

  function registerPayment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!row) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const amount = parseAmount(String(fields.get("amount") || ""));
    const bankReference = String(fields.get("bankReference") || "").trim();
    const date = String(fields.get("date") || "");
    const file = fields.get("image");
    if (!amount || !bankReference || !date || date > today) {
      setMessage("Enter the confirmed credit, bank reference and a payment date no later than today.");
      return;
    }
    if (records.some((p) => p.kind === "payment" && p.bankReference.toUpperCase() === bankReference.toUpperCase())) {
      setMessage("This bank reference is already recorded.");
      return;
    }
    const target = row.reference;
    startSaving(async () => {
      try {
        const evidence = file instanceof File && file.size ? await prepareEvidence(file) : undefined;
        const item: BankPayment = {
          kind: "payment",
          id: "payment:" + bankReference.toUpperCase(),
          reference: target,
          amount: amount.toString(),
          date,
          bankReference,
          evidence,
          evidenceName: evidence && file instanceof File ? file.name : undefined,
        };
        await saveFinanceRecord(item);
        setRecords((all) => [...all, item]);
        setPaymentId(item.id);
        form.reset();
        if (canSync && (row.fromMaster || bookRows.some((r) => r.number.toUpperCase() === row.reference))) {
          await postConfirmedPayment(item, row.reference, row.customer);
        } else {
          setMessage("Payment saved on this browser.");
        }
      } catch (error) {
        setMessage(error instanceof Error ? error.message : "Could not record this payment.");
      }
    });
  }

  function postPayment(item: BankPayment, invoice: LedgerRow) {
    startSaving(() => postConfirmedPayment(item, invoice.reference, invoice.customer));
  }

  async function postConfirmedPayment(item: BankPayment, invoiceRef: string, customer?: string) {
    try {
      const result = await syncReceipt({
        requestId: item.id,
        invoiceNo: invoiceRef,
        customer,
        date: item.date,
        amount: Number(BigInt(item.amount)) / 100,
        charges: 0,
      });
      if (result.received) setMessage(result.backedUp ? "Payment recorded and backed up to Sales Master." : "Payment recorded. " + (result.backupWarning || ""));
      if (!result.received) throw new Error(result.error || "The sync could not be confirmed.");
    } catch (error) {
      const reason = error instanceof Error ? error.message : "";
      setMessage("Payment saved on this browser. Use Sync to invoice book to retry. " + reason);
      return;
    }


    if (bookRows.some((book) => book.number.toUpperCase() === invoiceRef)) {
      try {
        const books = await bookOverview();
        if (books.storage) setStorageInfo(books.storage);
      } catch {
        // The payment is confirmed even if the quota refresh is unavailable.
      }
    } else {
      const refreshed = await getSalesMasterLedger();
      if (refreshed.ledger) setMaster(refreshed.ledger);
      setMasterMessage(refreshed.error ?? "");
    }
  }

  const invoicePicker = ledger.length > 0 && (
    <label>
      Select invoice
      <select
        value={row?.reference ?? ""}
        onChange={(event) => {
          selectReference(event.target.value);
          setPaymentId("");
          setEmail("");
        }}
      >
        {ledger.map((item) => (
          <option key={item.reference} value={item.reference}>
            {item.reference} · {item.customer} ({item.balance > BigInt(0) ? "Due " + money(item.balance) : "Paid"})
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <>
      <nav className={styles.financeNav} aria-label="Finance workspace">
        <div className={styles.brandRow}>
          <div className={styles.brandTitle}>
            <img src="/settle-icon.webp" alt="" width="36" height="36" />
            <div>
              <h1>Subata Settle</h1>
              <p className={styles.brandSub}>Subata Holdings Co., Ltd. · Commission &amp; Invoicing</p>
            </div>
          </div>
          <div className={styles.brandActions}>
            <button
              type="button"
              className={styles.refreshBtn}
              disabled={loading || saving}
              onClick={() => refreshAll(active === "withholding")}
            >
              {loading ? "Syncing…" : "Refresh data"}
            </button>
            <button
              type="button"
              className={styles.refreshBtn}
              aria-expanded={adminOpen}
              onClick={() => setAdminOpen(true)}
            >
              ⚙ Settings
            </button>
          </div>
        </div>
        <div className={styles.navTabs}>
          {tabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              disabled={saving}
              aria-pressed={active === id}
              onClick={() => navigate(id)}
            >
              {label}
              {id === "expenses" && <span className={styles.soonBadge}>Soon</span>}
            </button>
          ))}
        </div>
      </nav>

      <div className={styles.appShell}>
        <div className={styles.appContent}>
          {active === "overview" && (
            <section className={styles.financePanel}>
              <div className={styles.overviewHero}>
                <div>
                  <h2>Subata Settle Command Center</h2>
                  <p>Track open developer commissions, issue tax invoices, and log bank receipts in one place.</p>
                </div>
                <div className={styles.quickActions}>
                  <button type="button" className={styles.primaryBtn} onClick={() => navigate("input")}>
                    + New Sale
                  </button>
                  <button type="button" onClick={() => navigate("invoice")}>
                    Draft Invoice
                  </button>
                  <button
                    type="button"
                    onClick={() => jumpToPayment()}
                  >
                    Record Bank Payment
                  </button>
                </div>
              </div>

              <div className={styles.kpiGrid}>
                <div className={styles.kpiCard}>
                  <span>Awaiting payment</span>
                  <strong>{money(outstanding)}</strong>
                  <small>
                    {openInvoices.length} open invoice{openInvoices.length === 1 ? "" : "s"}
                  </small>
                </div>
                <div className={styles.kpiCard}>
                  <span>Collected to date</span>
                  <strong>{money(received)}</strong>
                  <small>Across {ledger.length} tracked invoice{ledger.length === 1 ? "" : "s"}</small>
                </div>
                <div className={styles.kpiCard}>
                  <span>Pending WHT certificates</span>
                  <strong>{pendingCertificates.length}</strong>
                  <small>Section 50 Bis to collect</small>
                </div>
                <div className={styles.kpiCard}>
                  <span>Invoice book storage</span>
                  <strong>{storageInfo ? storageInfo.percentUsed + "%" : loading ? "…" : "Unavailable"}</strong>
                  <small>
                    {storageInfo
                      ? `${Math.round(storageInfo.usedBytes / 1024)} KB of ${Math.round(storageInfo.limitBytes / 1024)} KB used`
                      : "Apps Script register"}
                  </small>
                </div>
              </div>

              <div className={styles.overviewSection}>
                <div className={styles.sectionHeader}>
                  <h3>Open Invoices Awaiting Payment</h3>
                  <button
                    type="button"
                    onClick={() => navigate("ledger")}
                  >
                    View full ledger
                  </button>
                </div>
                {loading && !loadedOnce ? (
                  <p role="status">Loading open invoices…</p>
                ) : openInvoices.length === 0 ? (
                  <p>All issued invoices are settled. Record a new sale or issue an invoice to begin.</p>
                ) : (
                  <div className={styles.tableWrap}>
                    <table>
                      <thead>
                        <tr>
                          <th>Invoice</th>
                          <th>Developer / Customer</th>
                          <th>Date</th>
                          <th>Balance due</th>
                          <th>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {openInvoices.map((item) => (
                          <tr key={item.reference}>
                            <td>
                              <strong>{item.reference}</strong>
                            </td>
                            <td>{item.developerName}</td>
                            <td>{formatInvoiceDate(item.date) || item.date}</td>
                            <td>
                              <span className={`${styles.badge} ${item.received > BigInt(0) ? styles.badgePartial : styles.badgeUnpaid}`}>
                                {money(item.balance)}
                              </span>
                            </td>
                            <td>
                              <button
                                type="button"
                                className={styles.inlineActionBtn}
                                onClick={() => jumpToPayment(item.reference)}
                              >
                                Record payment
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
              <div className={styles.overviewSection}>
                <div className={styles.sectionHeader}><h3>Next-Phase Finance Capabilities</h3></div>
                <div className={styles.roadmapGrid}>
                  {roadmap.map(([title, description]) => (
                    <article className={styles.kpiCard} key={title}>
                      <h4>{title}</h4>
                      <small>{description}</small>
                    </article>
                  ))}
                </div>
              </div>
            </section>
          )}

          <div hidden={active !== "input"}>
            <SaleInput
              onReview={(copy) => {
                setSale(copy);
                navigate("invoice");
              }}
            />
          </div>

          <div className={styles.invoiceArea} hidden={active !== "invoice"}>
            <InvoicePreview
              key={sale?.id || draftId}
              initialSale={sale}
              draftId={sale?.id || draftId}
              invoiceDate={today}
              bankAccount="795-169-806-0"
              prosperBankAccount="877-7-54176-7"
              canSync={canSync}
              onGoToCollections={jumpToPayment}
            />
          </div>

          {!["overview", "input", "invoice"].includes(active) && (
            <section className={styles.financePanel}>
              {active === "collections" && (
                <div className={styles.subTabs} role="group" aria-label="Collections views">
                  <button
                    type="button"
                    disabled={saving}
                    aria-pressed={collectionView === "payment"}
                    onClick={() => setCollectionView("payment")}
                  >
                    Record Bank Payment
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    aria-pressed={collectionView === "receipt"}
                    onClick={() => setCollectionView("receipt")}
                  >
                    Payment Receipts
                  </button>
                </div>
              )}

              {active === "ledger" && (
                <LedgerReport
                  rows={ledger}
                  loading={loading}
                  warning={
                    masterMessage && masterMessage !== "The sales master connection is pending."
                      ? masterMessage
                      : !canSync
                      ? "Sales Master is offline. This report uses available invoice records."
                      : ""
                  }
                  onRecordPayment={jumpToPayment}
                />
              )}

              <div className={styles.financeControls}>
                {loading && <p role="status">Syncing records…</p>}
                {message && <p role="status">{message}</p>}
                {active === "collections" && (
                  <p className={styles.privacyNote}>Bank records and screenshots are encrypted on this browser.</p>
                )}

                {active === "ledger" && (
                  <details>
                    <summary>Add an existing historical invoice manually</summary>
                    <form onSubmit={registerInvoice} className={styles.financeForm}>
                      <label>
                        Invoice reference
                        <input name="reference" maxLength={100} required />
                      </label>
                      <label>
                        Customer
                        <input name="customer" maxLength={160} required />
                      </label>
                      <label>
                        Invoice date
                        <input type="date" name="date" defaultValue={today} required />
                      </label>
                      <label>
                        Expected bank amount (THB)
                        <input name="expected" inputMode="decimal" required />
                      </label>
                      <label>
                        Withholding amount (THB)
                        <input name="withholding" inputMode="decimal" placeholder="0" />
                      </label>
                      <label>
                        Developer email
                        <input name="email" type="email" />
                      </label>
                      <button type="submit" disabled={loading || saving}>
                        Add to ledger
                      </button>
                    </form>
                  </details>
                )}

                {active === "collections" && collectionView === "payment" && (
                  <>
                    <h2>Record Bank Payment</h2>
                    <p>Select an open invoice below to log the actual THB received in your bank account.</p>
                    {invoicePicker}
                    {row ? (
                      <>
                        {row.unposted > BigInt(0) && <p>Local bank credits awaiting posting: {money(row.unposted)}.</p>}
                        <div className={styles.financeMetrics}>
                          <div>
                            Expected<strong>{money(BigInt(row.expected))}</strong>
                          </div>
                          <div>
                            Received<strong>{money(row.received)}</strong>
                          </div>
                          <div>
                            {row.balance === BigInt(0) ? "Status" : row.balance > BigInt(0) ? "Remaining due" : "Overpayment"}
                            <strong>
                              {row.balance === BigInt(0)
                                ? "Matched"
                                : money(row.balance > BigInt(0) ? row.balance : -row.balance)}
                            </strong>
                          </div>
                        </div>
                        <form onSubmit={registerPayment} className={styles.financeForm}>
                          <label>
                            Bank screenshot
                            <input name="image" type="file" accept="image/png,image/jpeg,image/webp" />
                          </label>
                          <label>
                            Confirmed amount credited (THB)
                            <input
                              key={`${row.reference}-${row.balance}`}
                              name="amount"
                              inputMode="decimal"
                              defaultValue={row.balance > BigInt(0) ? (Number(row.balance) / 100).toFixed(2) : ""}
                              required
                            />
                          </label>
                          <label>
                            Payment date
                            <input type="date" name="date" defaultValue={today} max={today} required />
                          </label>
                          <label>
                            Unique bank reference
                            <input name="bankReference" maxLength={100} placeholder="e.g. BBL-20261128-01" required />
                          </label>
                          <button type="submit" className={styles.primaryBtn} disabled={loading || saving}>
                            Save bank payment
                          </button>
                        </form>
                        {row.transactions.length > 0 && (
                          <button type="button" disabled={saving} onClick={() => setCollectionView("receipt")}>
                            View payment receipts
                          </button>
                        )}
                        {row.transactions.map((item) => (
                          <details key={item.id}>
                            <summary>
                              {formatInvoiceDate(item.date)} · {money(BigInt(item.amount))} · {item.bankReference}
                            </summary>
                            {item.evidence && (
                              <img src={item.evidence} alt="Saved bank transaction screenshot" className={styles.bankEvidence} />
                            )}
                            {canSync && (
                              <button type="button" disabled={saving} onClick={() => postPayment(item, row)}>
                                Sync to invoice book
                              </button>
                            )}
                          </details>
                        ))}
                      </>
                    ) : (
                      <p>No invoices found yet. Issue an invoice first or add an existing invoice under Ledger.</p>
                    )}
                  </>
                )}

                {active === "collections" && collectionView === "receipt" && (
                  <>
                    <h2>Payment Receipts</h2>
                    {invoicePicker}
                    {row && payment ? (
                      <>
                        <div className={styles.financeForm}>
                          <label>
                            Payment
                            <select value={payment.id} onChange={(event) => setPaymentId(event.target.value)}>
                              {row.transactions.map((item) => (
                                <option key={item.id} value={item.id}>
                                  {formatInvoiceDate(item.date)} · {money(BigInt(item.amount))}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label>
                            Recipient email
                            <input type="email" value={email || row.email} onChange={(event) => setEmail(event.target.value)} />
                          </label>
                        </div>
                        <div className={styles.actions}>
                          <button type="button" onClick={() => window.print()}>
                            Print / Save receipt as PDF
                          </button>
                          <a
                            href={draftEmail(
                              email || row.email,
                              "Payment receipt for " + row.reference,
                              "Dear Accounts Team,\n\nWe acknowledge receipt of " +
                                money(BigInt(payment.amount)) +
                                " on " +
                                formatInvoiceDate(payment.date) +
                                " against invoice " +
                                row.reference +
                                ". Please find the receipt attached.\n\nBest regards,\nSubata Holdings Co., Ltd."
                            )}
                          >
                            Open receipt email draft
                          </a>
                        </div>
                      </>
                    ) : (
                      <p>Record a bank payment first to generate its receipt.</p>
                    )}
                  </>
                )}

                {active === "withholding" && (
                  <>
                    {!loading && (
                      <InvoiceTaxes
                        history={history}
                        rows={bookRows}
                        legacy={taxData}
                        master={master}
                        dates={paidDates}
                        today={today}
                      />
                    )}
                    <h3>Withholding certificates (Section 50 Bis)</h3>
                    {invoicePicker}
                    {row && BigInt(row.withholding) > BigInt(0) ? (
                      <>
                        <p>
                          Withholding on invoice {row.reference}: {money(BigInt(row.withholding))}.{" "}
                          {row.certificateDate
                            ? "Certificate received " + formatInvoiceDate(row.certificateDate)
                            : "Certificate pending."}
                        </p>
                        <p>
                          Bank received {money(row.received)} · Balance due {money(row.balance > 0 ? row.balance : BigInt(0))}
                        </p>
                        <label>
                          Developer email
                          <input type="email" value={email || row.email} onChange={(event) => setEmail(event.target.value)} />
                        </label>
                        <div className={styles.actions}>
                          <a
                            href={draftEmail(
                              email || row.email,
                              "Withholding tax certificate request | " + row.reference,
                              "Dear Accounts Team,\n\nCould you please send the withholding tax certificate (Section 50 Bis) for invoice " +
                                row.reference +
                                "? The withholding shown on the invoice is " +
                                money(BigInt(row.withholding)) +
                                ". If the final amount withheld differs, please confirm it when you send the certificate.\n\nThank you,\nSubata Holdings Co., Ltd."
                            )}
                          >
                            Open certificate chaser draft
                          </a>
                          {!row.certificateDate && (
                            <button
                              type="button"
                              disabled={loading || saving}
                              onClick={() =>
                                persist(
                                  {
                                    kind: "certificate",
                                    id: "certificate:" + row.reference,
                                    reference: row.reference,
                                    date: today,
                                  },
                                  "Certificate marked received."
                                )
                              }
                            >
                              Mark certificate received
                            </button>
                          )}
                        </div>
                      </>
                    ) : (
                      <p>Choose an invoice with withholding recorded.</p>
                    )}
                  </>
                )}

                {active === "expenses" && (
                  <>
                    <h2>Subata Realty Expenses</h2>
                    <div className={styles.kpiGrid}>
                      <div className={styles.kpiCard}>
                        <span>Collected revenue (THB)</span>
                        <strong>{money(received)}</strong>
                      </div>
                      <div className={styles.kpiCard}>
                        <span>Business expenses (THB / INR / USD)</span>
                        <strong>Phase 2</strong>
                      </div>
                      <div className={styles.kpiCard}>
                        <span>Operating profit</span>
                        <strong>Phase 2</strong>
                      </div>
                    </div>
                    <h3>Planned expense categories</h3>
                    <ul className={styles.expenseCategories}>
                      {expenseCategories.map((category) => <li key={category}>{category}</li>)}
                    </ul>
                    <a href={financeSheet} target="_blank" rel="noreferrer" className={styles.primaryBtn}>
                      Open Finance Master Ledger Sheet
                    </a>
                  </>
                )}

              </div>
              {active === "collections" && collectionView === "receipt" && row && payment && (
                <PaymentReceipt row={row} payment={payment} />
              )}
            </section>
          )}
        </div>

        <aside className={`${styles.insightsRail} ${styles.noPrint}`} aria-label="Executive Insights">
          <section className={styles.insightCard}>
            <h2>Financial Position (THB)</h2>
            <dl className={styles.insightValues}>
              <div><dt>Total billed (expected)</dt><dd>{money(billed)}</dd></div>
              <div><dt>Collected</dt><dd>{money(received)}</dd></div>
              <div><dt>Balance due</dt><dd>{money(outstanding)}</dd></div>
            </dl>
            <div className={styles.insightProgress}>
              <div><span>Collection rate</span><strong>{rate.toFixed(1)}%</strong></div>
              <progress aria-label="Collection rate" max={100} value={Math.min(100, rate)} />
            </div>
          </section>
          <section className={styles.insightCard}>
            <h2>Action Radar</h2>
            <div className={styles.insightActions}>
              <button type="button" disabled={saving} onClick={() => jumpToPayment()}>
                <span>Open invoices</span><strong>{openInvoices.length}</strong>
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  selectReference(pendingCertificates[0]?.reference ?? "");
                  setEmail("");
                  navigate("withholding");
                }}
              >
                <span>Pending WHT certificates</span><strong>{pendingCertificates.length}</strong>
              </button>
              <button type="button" disabled={saving} onClick={() => navigate("expenses")}>
                <span>Business expenses</span><strong>Phase 2</strong>
              </button>
              <button type="button" disabled={saving} onClick={() => setAdminOpen(true)}>
                <span>Invoice Books storage</span>
                <strong>{storageInfo ? storageInfo.percentUsed + "%" : loading ? "…" : "Unavailable"}</strong>
              </button>
            </div>
            {storageInfo && (
              <div className={styles.insightProgress}>
                <progress aria-label="Invoice Books storage used" max={100} value={Math.min(100, storageInfo.percentUsed)} />
                <small>
                  {Math.round(storageInfo.usedBytes / 1024)} KB of {Math.round(storageInfo.limitBytes / 1024)} KB used
                </small>
              </div>
            )}
          </section>
          <section className={styles.insightCard}>
            <h2>Recent Collections</h2>
            {recentCollections.length > 0 ? (
              <ul className={styles.recentCollections}>
                {recentCollections.map((item) => (
                  <li key={item.id}>
                    <div>
                      <strong>{item.reference}</strong>
                      <small>{formatInvoiceDate(item.date) || item.date}</small>
                    </div>
                    <strong>{money(BigInt(item.amount))}</strong>
                  </li>
                ))}
              </ul>
            ) : (
              <p>{loading ? "Loading payments…" : "No recorded bank payments."}</p>
            )}
          </section>
          <section className={styles.insightCard}>
            <h2>Connected Workbooks</h2>
            <div className={styles.workbookLinks}>
              <a href={sheet} target="_blank" rel="noreferrer">Sales Master Google Sheet</a>
              <a href={financeSheet} target="_blank" rel="noreferrer">Finance &amp; Expenses Master Sheet</a>
            </div>
          </section>
        </aside>
      </div>
          {adminOpen && (
        <div className={`${styles.drawerBackdrop} ${styles.noPrint}`} onClick={() => setAdminOpen(false)}>
          <aside
            className={styles.drawerPanel}
            role="dialog"
            aria-modal="true"
            aria-labelledby="admin-drawer-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className={styles.drawerHeader}>
              <div>
                <p className={styles.accessEyebrow} style={{ color: "#85735d" }}>Admin &amp; Disaster Recovery</p>
                <h2 id="admin-drawer-title">Settings &amp; Sales Master</h2>
              </div>
              <button type="button" className={styles.drawerClose} onClick={() => setAdminOpen(false)} aria-label="Close settings">
                ✕
              </button>
            </div>
            <div className={styles.drawerBody}>
              <section className={styles.drawerSection}>
                <h3>Sales Master Auto-Backup</h3>
                <p className={styles.drawerStatus}>
                  <span className={`${styles.badge} ${master ? styles.badgePaid : styles.badgePartial}`}>
                    {master ? "Connected & Active" : "Setup Needed / Offline"}
                  </span>
                </p>
                <p>
                  Every approved invoice and bank collection logged in Subata Settle is automatically mirrored to your{" "}
                  <strong>Sales Master</strong> Google Sheet (<em>Invoice Register</em> &amp; <em>Collections Log</em>) so your records stay safe even if the website ever goes down.
                </p>
                {masterMessage && !master && (
                  <p className={styles.railMuted}>Status detail: {masterMessage}</p>
                )}
                <button
                  type="button"
                  className={styles.primaryBtn}
                  disabled={loading || saving}
                  onClick={() => refreshAll(true)}
                >
                  {loading ? "Checking connection…" : "Test & Refresh Backup Connection"}
                </button>
              </section>

              <section className={styles.drawerSection}>
                <h3>Invoice Books Storage</h3>
                <p>
                  {storageInfo
                    ? `${Math.round(storageInfo.usedBytes / 1024)} KB used of ${Math.round(storageInfo.limitBytes / 1024)} KB (${storageInfo.percentUsed}%).`
                    : "Storage usage is unavailable."}
                </p>
                {storageInfo && (
                  <div className={styles.progressTrack}>
                    <div
                      className={styles.progressFill}
                      style={{ width: `${Math.min(100, storageInfo.percentUsed)}%` }}
                    />
                  </div>
                )}
              </section>

              <section className={styles.drawerSection}>
                <h3>Master Google Sheets</h3>
                <div className={styles.railLinks}>
                  <a href={sheet} target="_blank" rel="noreferrer">
                    Open Sales Master Google Sheet ↗
                  </a>
                  <a href={financeSheet} target="_blank" rel="noreferrer">
                    Open Finance &amp; Expenses Master Sheet ↗
                  </a>
                </div>
              </section>
            </div>
          </aside>
        </div>
      )}
    </>
  );
}
