"use client";

import { useCallback, useEffect, useState, useTransition } from "react";
import type { FormEvent } from "react";
import { InvoicePreview } from "./invoice-preview";
import { LedgerReport } from "./ledger-report";
import { SaleInput } from "./sale-input";
import type { SalesCopy } from "./history-types";
import { parseAmount } from "./amounts";
import { formatInvoiceDate } from "./invoice-format";
import { openEditableInvoices } from "./history-actions";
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
const tabs = [
  ["overview", "Overview"],
  ["input", "Sale Input"],
  ["invoice", "Invoices"],
  ["collections", "Collections & Ledger"],
  ["withholding", "Tax Summary"],
  ["sales", "Sales Master"],
] as const;
type Tab = (typeof tabs)[number][0];
type CollectionView = "ledger" | "payment" | "receipt";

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
  const [collectionView, setCollectionView] = useState<CollectionView>("ledger");
  const [sale, setSale] = useState<SalesCopy>();
  const [records, setRecords] = useState<FinanceRecord[]>([]);
  const [master, setMaster] = useState<MasterLedger>();
  const [taxData, setTaxData] = useState<TaxData>();
  const [bookRows, setBookRows] = useState<BookRow[]>([]);
  const [paidDates, setPaidDates] = useState<Record<string, string>>({});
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
                reference: r.number,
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

  const ledger = buildLedger(history, records, master);
  const row = ledger.find((item) => item.reference === reference) ?? ledger[0];
  const payment = row?.transactions.find((item) => item.id === paymentId) ?? row?.transactions[0];

  const openInvoices = ledger.filter((item) => item.balance > BigInt(0));
  const totalOutstanding = openInvoices.reduce((sum, item) => sum + item.balance, BigInt(0));
  const totalReceived = ledger.reduce((sum, item) => sum + item.received, BigInt(0));
  const pendingWhtCount = ledger.filter((item) => BigInt(item.withholding) > BigInt(0) && !item.certificateDate).length;

  function navigate(tab: Tab) {
    setMessage("");
    setActive(tab);
  }

  function jumpToPayment(invoiceRef: string) {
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
    if (!amount || !bankReference || date > today) {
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
        if (canSync && (row.fromMaster || bookRows.some((r) => r.number === row.reference))) {
          await postConfirmedPayment(item, row.reference);
        } else {
          setMessage("Payment saved on this browser.");
        }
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
      requestId: item.id,
      invoiceNo: invoiceRef,
      date: item.date,
      amount: Number(BigInt(item.amount)) / 100,
      charges: 0,
    });
    if (result.received) {
      setMessage("Payment recorded and synced.");
      const refreshed = await getSalesMasterLedger();
      if (refreshed.ledger) setMaster(refreshed.ledger);
      setMasterMessage(refreshed.error ?? "");
    } else {
      setMessage("Payment saved on this browser. Retry recording the payment. " + (result.error || ""));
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
          <button
            type="button"
            className={styles.refreshBtn}
            disabled={loading || saving}
            onClick={() => refreshAll(active === "withholding")}
          >
            {loading ? "Syncing…" : "Refresh data"}
          </button>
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
            </button>
          ))}
        </div>
      </nav>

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
                onClick={() => {
                  setCollectionView("payment");
                  navigate("collections");
                }}
              >
                Record Bank Payment
              </button>
            </div>
          </div>

          <div className={styles.kpiGrid}>
            <div className={styles.kpiCard}>
              <span>Awaiting payment</span>
              <strong>{money(totalOutstanding)}</strong>
              <small>
                {openInvoices.length} open invoice{openInvoices.length === 1 ? "" : "s"}
              </small>
            </div>
            <div className={styles.kpiCard}>
              <span>Collected to date</span>
              <strong>{money(totalReceived)}</strong>
              <small>Across {ledger.length} tracked invoice{ledger.length === 1 ? "" : "s"}</small>
            </div>
            <div className={styles.kpiCard}>
              <span>Pending WHT certificates</span>
              <strong>{pendingWhtCount}</strong>
              <small>Section 50 Bis to collect</small>
            </div>
            <div className={styles.kpiCard}>
              <span>Invoice book storage</span>
              <strong>{storageInfo ? storageInfo.percentUsed + "%" : loading ? "…" : "Ready"}</strong>
              <small>
                {storageInfo
                  ? Math.round(storageInfo.usedBytes / 1024) + " KB of 500 KB used"
                  : "Apps Script register"}
              </small>
            </div>
          </div>

          <div className={styles.overviewSection}>
            <div className={styles.sectionHeader}>
              <h3>Open Invoices Awaiting Payment</h3>
              <button
                type="button"
                onClick={() => {
                  setCollectionView("ledger");
                  navigate("collections");
                }}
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

      {active && !["overview", "input", "invoice"].includes(active) && (
        <section className={styles.financePanel}>
          {active === "collections" && (
            <div className={styles.subTabs} role="tablist" aria-label="Collections views">
              <button
                type="button"
                role="tab"
                aria-selected={collectionView === "ledger"}
                onClick={() => setCollectionView("ledger")}
              >
                All Invoices &amp; Ledger
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={collectionView === "payment"}
                onClick={() => setCollectionView("payment")}
              >
                Record Bank Payment
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={collectionView === "receipt"}
                onClick={() => setCollectionView("receipt")}
              >
                Payment Receipts
              </button>
            </div>
          )}

          {active === "collections" && collectionView === "ledger" && (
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
            {active !== "sales" && (
              <p className={styles.privacyNote}>Bank records and screenshots are encrypted on this browser.</p>
            )}

            {active === "collections" && collectionView === "ledger" && (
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
                          key={row.reference + "-amt"}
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
                  <p>No invoices found yet. Issue an invoice first or add an existing invoice under All Invoices &amp; Ledger.</p>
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

            {active === "sales" && (
              <>
                <h2>Sales Master &amp; Storage</h2>
                <p>
                  {master
                    ? "Connected to your historical Sales Master Google Sheet."
                    : masterMessage
                    ? "Sales Master status: " + masterMessage + " (You can still open the workbook directly below.)"
                    : canSync
                    ? "Invoice Books storage is active. Click below to open your Master Sales workbook."
                    : "The Sheets connection is offline. You can open the workbook directly below."}
                </p>
                {storageInfo && (
                  <p>
                    <strong>Invoice Books storage:</strong> {Math.round(storageInfo.usedBytes / 1024)} KB used of{" "}
                    {Math.round(storageInfo.limitBytes / 1024)} KB ({storageInfo.percentUsed}%).
                  </p>
                )}
                <a href={sheet} target="_blank" rel="noreferrer">
                  Open Sales Master Google Sheet
                </a>
              </>
            )}
          </div>
          {active === "collections" && collectionView === "receipt" && row && payment && (
            <PaymentReceipt row={row} payment={payment} />
          )}
        </section>
      )}
    </>
  );
}
