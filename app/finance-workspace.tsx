"use client";

import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import type { FormEvent } from "react";
import { InvoicePreview } from "./invoice-preview";
import { LedgerReport } from "./ledger-report";
import { SaleInput } from "./sale-input";
import type { SalesCopy } from "./history-types";
import { parseAmount } from "./amounts";
import { formatDateDMY, formatInvoiceDate } from "./invoice-format";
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
import { getExpenseMeta, submitExpense, type ExpenseMeta, type ExpensePayer } from "./expense-sync";
import styles from "./preview.module.css";
import { BankReconciliation } from "./reconciliation/workspace";
import { invoiceCandidates } from "./reconciliation/candidates";

const salesMasterSheet = "https://docs.google.com/spreadsheets/d/1j_-TGhxNVz0RcGQngkIW_j2F96hRLMAZHqMu8_dtrmg/edit";
const financeMasterSheet = "https://docs.google.com/spreadsheets/d/1S2EmlZybCb4iNC5cTCFmsp7whUottIdcKIn2zsyo_2k/edit";

const tabs = [
  ["overview", "Overview"],
  ["input", "Sale Input"],
  ["invoice", "Invoices"],
  ["collections", "Collections"],
  ["ledger", "Ledger"],
  ["expenses", "Expenses"],
  ["reconciliation", "Bank Reconciliation"],
  ["withholding", "Tax Summary"],
] as const;
type Tab = (typeof tabs)[number][0];
type CollectionView = "payment" | "receipt";

const plannedExpenseCategories = [
  { name: "Marketing & Lead Generation", desc: "Meta/Google ads, property portals, photography & video shoots" },
  { name: "Phuket Travel & Site Visits", desc: "Flights, fuel, client hospitality, and developer site tours" },
  { name: "Accounting & Legal", desc: "Monthly bookkeeping, VAT/WHT filings, audit, and contract review" },
  { name: "Buyer Cashback & Concessions", desc: "Promised buyer rebates and closing-cost credits" },
  { name: "Sub-Agent & Referral Payouts", desc: "Co-broker commission splits and referral fees" },
  { name: "Software, Office & Admin", desc: "Workspace, domain/hosting, CRM tools, and Phuket office costs" },
];

const phase2Modules = [
  {
    id: "expenses",
    title: "Business Expenses & P&L",
    tag: "Phase 2 · Next up",
    desc: "Log THB, INR & USD operating expenses with receipt uploads so Settle shows real net profit alongside commission revenue.",
    actionLabel: "Preview Expenses tab",
  },
  {
    id: "pipeline",
    title: "Commission Pipeline & Milestones",
    tag: "Phase 2 · Planned",
    desc: "Track booked units through Contract, Down Payment, and Handover so you know exactly when each developer invoice can be raised.",
    actionLabel: "Open Sale Input",
  },
  {
    id: "payouts",
    title: "Buyer Cashback & Sub-Agent Splits",
    tag: "Phase 2 · Planned",
    desc: "Match promised buyer rebates and co-broker fees against gross developer commissions to protect your true net margin.",
    actionLabel: "View Ledger",
  },
  {
    id: "accountant",
    title: "Monthly Accountant Export Pack",
    tag: "Phase 2 · Planned",
    desc: "One-click monthly bundle of Tax Invoices, Bank Receipts, VAT PP30 totals, and WHT Section 50 Bis status for your accountant.",
    actionLabel: "Open Tax Summary",
  },
] as const;

async function loadIssuedHistory() {
  const local = savedOnDevice();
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
  prosperDraftId,
  today,
  canSync,
}: {
  draftId: string;
  prosperDraftId?: string;
  today: string;
  canSync: boolean;
}) {
  const [active, setActive] = useState<Tab>("overview");
  const [reconciliationOpened, setReconciliationOpened] = useState(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [expenseMeta, setExpenseMeta] = useState<ExpenseMeta>();
  const [expPayer, setExpPayer] = useState<ExpensePayer>("Amit");
  const [expCurrency, setExpCurrency] = useState("THB");
  const [expCountry, setExpCountry] = useState("Thailand");
  const [expStatus, setExpStatus] = useState("");
  const [expFilter, setExpFilter] = useState<"All" | ExpensePayer>("All");
  const [collectionView, setCollectionView] = useState<CollectionView>("payment");
  const [invoiceMode, setInvoiceMode] = useState<"sales" | "prosper">("sales");
  const [invoiceModeSignal, setInvoiceModeSignal] = useState(0);
  const [sale, setSale] = useState<SalesCopy>();
  const [saleSaveMessage, setSaleSaveMessage] = useState("");
  const [savingSale, setSavingSale] = useState(false);
  const [reviewCount, setReviewCount] = useState(0);
  const invoiceArea = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (reviewCount) invoiceArea.current?.focus();
  }, [reviewCount]);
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
                reference: r.number.toUpperCase(),
                amount: p.amount,
                bankReference: p.bankReference || p.id.replace(/^payment:/, ""),
                evidenceUrl: p.evidenceUrl,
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

  useEffect(() => {
    if ((active === "expenses" || active === "overview") && !expenseMeta) {
      getExpenseMeta().then(setExpenseMeta).catch(() => {});
    }
  }, [active, expenseMeta]);

  const ledger = buildLedger(history, records, master).map((item) => ({
    ...item,
    // The Sales Master balance already includes posted credits.
    received: item.received + item.unposted,
    balance: item.balance - item.unposted,
  }));
  const row = ledger.find((item) => item.reference === reference) ?? ledger[0];
  const payment = row?.transactions.find((item) => item.id === paymentId) ?? row?.transactions[0];

  const openInvoices = ledger.filter((item) => item.balance > BigInt(0));
  const totalExpected = ledger.reduce((sum, item) => sum + BigInt(item.expected), BigInt(0));
  const totalReceived = ledger.reduce((sum, item) => sum + item.received, BigInt(0));
  const totalOutstanding = openInvoices.reduce((sum, item) => sum + item.balance, BigInt(0));
  const collectionPct =
    totalExpected > BigInt(0)
      ? Math.min(100, Math.round((Number(totalReceived) / Number(totalExpected)) * 100))
      : 0;
  const pendingWhtCount = ledger.filter((item) => BigInt(item.withholding) > BigInt(0) && !item.certificateDate).length;

  const recentPayments = ledger
    .flatMap((inv) =>
      inv.transactions.map((tx) => ({
        ...tx,
        invoiceRef: inv.reference,
        developerName: inv.developerName,
      }))
    )
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 4);

  function navigate(tab: Tab) {
    if (tab === "reconciliation") {
      setReconciliationOpened(true);
      if (loadedOnce && !loading) void refreshAll(false);
    }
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
          setMessage("Payment saved and updated across Ledger, Overview, and Tax Summary.");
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
    const result = await syncReceipt({
      requestId: item.id,
      invoiceNo: invoiceRef,
      date: item.date,
      amount: Number(BigInt(item.amount)) / 100,
      charges: 0,
      customer,
    });
    if (result.received) {
      const backupText = result.backedUp
        ? " Auto-backed up to Sales Master."
        : result.backupWarning
        ? " (Sales Master backup: " + result.backupWarning + ")"
        : "";
      setMessage("Payment recorded and synced across Ledger, Overview, and Receipts." + backupText);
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

  const isProsperView = active === "invoice" && invoiceMode === "prosper";
  const isSalesInvoiceView = active === "invoice" && invoiceMode === "sales";
  useEffect(() => {
    const theme = isProsperView ? "prosper" : active === "reconciliation" ? "reconciliation" : "default";
    document.body.dataset.workspaceTheme = theme;
    return () => {
      delete document.body.dataset.workspaceTheme;
    };
  }, [active, isProsperView]);

  function openProsper() {
    setInvoiceMode("prosper");
    setInvoiceModeSignal((n) => n + 1);
    navigate("invoice");
  }

  function openSalesInvoices() {
    setInvoiceMode("sales");
    setInvoiceModeSignal((n) => n + 1);
    navigate("invoice");
  }

  return (
    <>
      <nav className={styles.financeNav} aria-label="Finance workspace">
        <div className={styles.brandRow}>
          <div className={styles.brandTitle}>
            <img src="/settle-icon.webp" alt="" width="36" height="36" />
            <div>
              <h1>Subata Settle</h1>
              <p className={styles.brandSub}>Subata Holdings Co., Ltd. · Commission, Invoicing &amp; Finance Control</p>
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
              className={id === "reconciliation" ? styles.navBtnRecon : undefined}
              disabled={saving}
              aria-pressed={id === "invoice" ? isSalesInvoiceView : active === id}
              onClick={() => (id === "invoice" ? openSalesInvoices() : navigate(id))}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className={styles.navBtnProsper}
            disabled={saving}
            aria-pressed={isProsperView}
            onClick={openProsper}
          >
            Prosper (Property Mgmt)
          </button>
        </div>
      </nav>

      <div className={styles.appShell}>
        <div className={styles.mainColumn}>
          {reconciliationOpened && (
            <div hidden={active !== "reconciliation"}>
              <BankReconciliation
                today={today}
                invoices={invoiceCandidates(ledger, history)}
                invoiceNotice={loading ? "Loading invoice and ledger records…" : masterMessage || (!loadedOnce ? message : "")}
                onRefreshInvoices={() => void refreshAll(false)}
                refreshingInvoices={loading}
              />
            </div>
          )}
          {active === "overview" && (
            <section className={styles.financePanel}>
              <div className={styles.overviewHero}>
                <div>
                  <h2>Subata Settle Command Center</h2>
                  <p>Track developer commissions, issue tax invoices, log bank collections, and review your full ledger.</p>
                </div>
                <div className={styles.quickActions}>
                  <button type="button" className={styles.primaryBtn} onClick={() => navigate("input")}>
                    + New Sale
                  </button>
                  <button type="button" className={styles.prosperBtn} onClick={openProsper}>
                    + Prosper Property Mgmt
                  </button>
                  <button type="button" className={styles.reconBtn} onClick={() => navigate("reconciliation")}>
                    Bank Reconciliation
                  </button>
                  <button type="button" onClick={openSalesInvoices}>
                    Draft Invoice
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setCollectionView("payment");
                      navigate("collections");
                    }}
                  >
                    Record Collection
                  </button>
                </div>
              </div>

              <div className={styles.kpiGrid}>
                <div className={styles.kpiCard}>
                  <span>Total billed (THB)</span>
                  <strong>{money(totalExpected)}</strong>
                  <small>
                    {ledger.length} tracked invoice{ledger.length === 1 ? "" : "s"}
                  </small>
                </div>
                <div className={styles.kpiCard}>
                  <span>Collected to date</span>
                  <strong>{money(totalReceived)}</strong>
                  <small>{collectionPct}% collection rate</small>
                </div>
                <div className={styles.kpiCard}>
                  <span>Outstanding balance</span>
                  <strong>{money(totalOutstanding)}</strong>
                  <small>
                    {openInvoices.length} open invoice{openInvoices.length === 1 ? "" : "s"}
                  </small>
                </div>
                <div className={styles.kpiCard}>
                  <span>Pending WHT certs</span>
                  <strong>{pendingWhtCount}</strong>
                  <small>Section 50 Bis to collect</small>
                </div>
              </div>

              <div className={styles.overviewSection}>
                <div className={styles.sectionHeader}>
                  <h3>Open Invoices Awaiting Payment</h3>
                  <button type="button" onClick={() => navigate("ledger")}>
                    Open full ledger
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
                          <th>Expected</th>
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
                            <td>{money(BigInt(item.expected))}</td>
                            <td>
                              <span
                                className={`${styles.badge} ${
                                  item.received > BigInt(0) ? styles.badgePartial : styles.badgeUnpaid
                                }`}
                              >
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
                <div className={styles.sectionHeader}>
                  <h3>Next-Phase Finance Capabilities</h3>
                  <span className={styles.phaseBadge}>Modular roadmap</span>
                </div>
                <div className={styles.roadmapGrid}>
                  {phase2Modules.map((mod) => (
                    <div key={mod.id} className={styles.roadmapCard}>
                      <div className={styles.roadmapTop}>
                        <strong>{mod.title}</strong>
                        <span className={styles.phaseBadge}>{mod.tag}</span>
                      </div>
                      <p>{mod.desc}</p>
                      <button
                        type="button"
                        className={styles.inlineActionBtn}
                        onClick={() => {
                          if (mod.id === "expenses") navigate("expenses");
                          else if (mod.id === "pipeline") navigate("input");
                          else if (mod.id === "payouts") navigate("ledger");
                          else navigate("withholding");
                        }}
                      >
                        {mod.actionLabel}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          )}

          <div hidden={active !== "input"}>
            <SaleInput
              onReview={(copy) => {
                setSale(copy);
                setInvoiceMode("sales");
                setReviewCount(count => count + 1);
                setSavingSale(true);
                setSaleSaveMessage("Saving sale draft…");
                navigate("invoice");
              }}
              onSaveStatus={(message) => {
                setSavingSale(false);
                setSaleSaveMessage(message);
              }}
            />
          </div>

          <div ref={invoiceArea} tabIndex={-1} className={styles.invoiceArea} hidden={active !== "invoice"}>
            {saleSaveMessage && <p role="status" className={styles.noPrint}>{saleSaveMessage}</p>}
            <InvoicePreview
              key={sale ? `${sale.id}-${reviewCount}` : draftId}
              initialSale={sale}
              savingSale={savingSale}
              draftId={sale?.id || draftId}
              prosperDraftId={prosperDraftId}
              invoiceDate={today}
              bankAccount="795-169-806-0"
              prosperBankAccount="877-7-54176-7"
              canSync={canSync}
              onGoToCollections={jumpToPayment}
              initialMode={invoiceMode}
              modeSignal={invoiceModeSignal}
              onModeChange={setInvoiceMode}
              onDataChanged={() => void refreshAll(false)}
            />
          </div>

          {active === "collections" && (
            <section className={styles.financePanel}>
              <div className={styles.subTabs} role="tablist" aria-label="Collections views">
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

              <div className={styles.financeControls}>
                {loading && <p role="status">Syncing records…</p>}
                {message && <p role="status">{message}</p>}
                <p className={styles.privacyNote}>
                  Payments logged here automatically update your Ledger, Overview totals, and Receipts. Bank screenshots stay encrypted on this browser.
                </p>

                {collectionView === "payment" && (
                  <>
                    <h2>Record Bank Collection</h2>
                    <p>Select an invoice below to log the exact THB credited to your bank account.</p>
                    {invoicePicker}
                    {row ? (
                      <>
                        {row.unposted > BigInt(0) && <p>Local bank credits awaiting posting: {money(row.unposted)}.</p>}
                        <div className={styles.financeMetrics}>
                          <div className={styles.metricHighlight}>
                            Expected (THB)<strong>{money(BigInt(row.expected))}</strong>
                          </div>
                          <div>
                            Received (THB)<strong>{money(row.received)}</strong>
                          </div>
                          <div>
                            {row.balance === BigInt(0) ? "Status" : row.balance > BigInt(0) ? "Balance due" : "Overpayment"}
                            <strong>
                              {row.balance === BigInt(0)
                                ? "Paid in full"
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
                        {row.transactions.length > 0 && (
                          <div className={styles.overviewSection}>
                            <h3>Recorded Payments for {row.reference}</h3>
                            {row.transactions.map((item) => (
                              <details key={item.id}>
                                <summary>
                                  {formatInvoiceDate(item.date)} · {money(BigInt(item.amount))} · {item.bankReference}
                                </summary>
                                {item.evidence && (
                                  <img
                                    src={item.evidence}
                                    alt="Saved bank transaction screenshot"
                                    className={styles.bankEvidence}
                                  />
                                )}
                                {item.evidenceUrl && (
                                  <p className={styles.slipDriveLink}>
                                    <a href={item.evidenceUrl} target="_blank" rel="noreferrer">
                                      Open payment slip in Google Drive ↗
                                    </a>
                                  </p>
                                )}
                                <div className={styles.actions} style={{ marginTop: "0.5rem" }}>
                                  {canSync && (
                                    <button type="button" disabled={saving} onClick={() => postPayment(item, row)}>
                                      Sync to invoice book
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setPaymentId(item.id);
                                      setCollectionView("receipt");
                                    }}
                                  >
                                    View / print receipt
                                  </button>
                                </div>
                              </details>
                            ))}
                          </div>
                        )}
                      </>
                    ) : (
                      <p>No invoices found yet. Issue an invoice first or add a historical invoice on the Ledger tab.</p>
                    )}
                  </>
                )}

                {collectionView === "receipt" && (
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
              </div>
              {collectionView === "receipt" && row && payment && <PaymentReceipt row={row} payment={payment} />}
            </section>
          )}

          {active === "ledger" && (
            <section className={styles.financePanel}>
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
              <div className={styles.financeControls}>
                {message && <p role="status">{message}</p>}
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
              </div>
            </section>
          )}

          {active === "expenses" && (
            <section className={styles.financePanel}>
              <div className={styles.overviewHero}>
                <div>
                  <h2>Expenses &amp; Operating Profit</h2>
                  <p>
                    Log expenses directly to <strong>12 Amit Entry</strong>, <strong>13 Aneesh Entry</strong>, or{" "}
                    <strong>14 Alaknanda Entry</strong> in your Finance Master Ledger. Currencies stay separate.
                  </p>
                </div>
                <div className={styles.actions}>
                  <button type="button" onClick={() => getExpenseMeta().then(setExpenseMeta)}>
                    Refresh expenses
                  </button>
                  <a href={financeMasterSheet} target="_blank" rel="noreferrer">
                    Open Finance Sheet ↗
                  </a>
                </div>
              </div>

              <div className={styles.kpiGrid}>
                <div className={styles.kpiCard}>
                  <span>Collected revenue (THB)</span>
                  <strong>{money(totalReceived)}</strong>
                  <small>From Settle Collections</small>
                </div>
                <div className={styles.kpiCard}>
                  <span>THB expenses</span>
                  <strong>
                    ฿{(expenseMeta?.totals.THB || 0).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </strong>
                  <small>Amit · Aneesh · Alaknanda</small>
                </div>
                <div className={styles.kpiCard}>
                  <span>INR expenses</span>
                  <strong>
                    ₹{(expenseMeta?.totals.INR || 0).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </strong>
                  <small>Kept separate from THB</small>
                </div>
                <div className={styles.kpiCard}>
                  <span>USD expenses</span>
                  <strong>
                    ${(expenseMeta?.totals.USD || 0).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </strong>
                  <small>Kept separate from THB &amp; INR</small>
                </div>
                <div className={styles.kpiCard}>
                  <span>THB operating position</span>
                  <strong>
                    {money(totalReceived - BigInt(Math.round((expenseMeta?.totals.THB || 0) * 100)))}
                  </strong>
                  <small>Collected THB − Reported THB expenses</small>
                </div>
              </div>

              {expenseMeta && !expenseMeta.configured && (
                <p className={styles.accessError} role="alert" style={{ marginBottom: "0.75rem" }}>
                  {expenseMeta.error}
                </p>
              )}

              <div className={styles.overviewSection}>
                <h3>Spend by Team Member (Click to Filter)</h3>
                <div className={styles.roadmapGrid}>
                  {(["Amit", "Aneesh", "Alaknanda"] as const).map((member) => {
                    const stats = expenseMeta?.byPayer?.[member] || { THB: 0, INR: 0, USD: 0, count: 0 };
                    const isSelected = expFilter === member;
                    return (
                      <button
                        key={member}
                        type="button"
                        className={`${styles.payerCard} ${isSelected ? styles.payerCardActive : ""}`}
                        aria-pressed={isSelected}
                        onClick={() => setExpFilter(isSelected ? "All" : member)}
                      >
                        <div className={styles.roadmapTop}>
                          <strong>{member}</strong>
                          <span className={styles.phaseBadge}>
                            {stats.count} {stats.count === 1 ? "entry" : "entries"}
                          </span>
                        </div>
                        <div className={styles.payerCardTotals}>
                          {(member !== "Aneesh" || stats.THB > 0) && (
                            <span>฿{stats.THB.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                          )}
                          <span>₹{stats.INR.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                          <span>${stats.USD.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</span>
                        </div>
                        <small style={{ color: "#5b554b" }}>
                          {isSelected ? "Showing " + member + " · Click to show all" : "Click to view " + member + "'s entries"}
                        </small>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className={styles.overviewSection}>
                <h3>1-Tap Mobile Entry Links (Share With Team)</h3>
                <div className={styles.roadmapGrid}>
                  <div className={styles.roadmapCard}>
                    <strong>Amit Mobile Entry</strong>
                    <p>Default Thailand / THB (also supports USD &amp; INR).</p>
                    <a href="/expense/amit" target="_blank" rel="noreferrer">Open /expense/amit ↗</a>
                  </div>
                  <div className={styles.roadmapCard}>
                    <strong>Aneesh Mobile Entry</strong>
                    <p>Default India / INR (also supports USD).</p>
                    <a href="/expense/aneesh" target="_blank" rel="noreferrer">Open /expense/aneesh ↗</a>
                  </div>
                  <div className={styles.roadmapCard}>
                    <strong>Alaknanda Mobile Entry</strong>
                    <p>Default Thailand / THB (also supports USD &amp; INR).</p>
                    <a href="/expense/alaknanda" target="_blank" rel="noreferrer">Open /expense/alaknanda ↗</a>
                  </div>
                </div>
              </div>

              <div className={styles.overviewSection}>
                <h3>Log New Expense</h3>
                <form
                  className={styles.financeForm}
                  onSubmit={(e) => {
                    e.preventDefault();
                    const form = e.currentTarget;
                    const fd = new FormData(form);
                    const amount = Number(fd.get("amount"));
                    const purpose = String(fd.get("purpose") || "").trim();
                    if (!Number.isFinite(amount) || amount <= 0 || !purpose) {
                      setExpStatus("Enter a valid positive amount and purpose.");
                      return;
                    }
                    setExpStatus("Saving to " + expPayer + " Entry…");
                    startSaving(async () => {
                      const res = await submitExpense({
                        payer: expPayer,
                        date: String(fd.get("date") || today),
                        country: expCountry,
                        currency: expCurrency,
                        amount,
                        vendor: String(fd.get("vendor") || ""),
                        category: String(fd.get("category") || "Office & Admin"),
                        purpose,
                        paymentMethod: String(fd.get("paymentMethod") || ""),
                        businessStatus: String(fd.get("businessStatus") || "Business"),
                        paymentStatus: String(fd.get("paymentStatus") || "Paid"),
                        notes: String(fd.get("notes") || ""),
                      });
                      if (res.error) {
                        setExpStatus("Error: " + res.error);
                        return;
                      }
                      form.reset();
                      setExpStatus("Saved to " + expPayer + " Entry (Row " + res.rowNumber + ").");
                      const fresh = await getExpenseMeta();
                      setExpenseMeta(fresh);
                    });
                  }}
                >
                  <label>
                    Payer
                    <select
                      value={expPayer}
                      onChange={(e) => {
                        const p = e.target.value as ExpensePayer;
                        setExpPayer(p);
                        if (p === "Aneesh") {
                          setExpCurrency("INR");
                          setExpCountry("India");
                        } else {
                          setExpCurrency("THB");
                          setExpCountry("Thailand");
                        }
                      }}
                    >
                      <option value="Amit">Amit (12 Amit Entry)</option>
                      <option value="Aneesh">Aneesh (13 Aneesh Entry)</option>
                      <option value="Alaknanda">Alaknanda (14 Alaknanda Entry)</option>
                    </select>
                  </label>
                  <label>
                    Date
                    <input type="date" name="date" defaultValue={today} max={today} required />
                  </label>
                  <label>
                    Currency
                    <select
                      value={expCurrency}
                      onChange={(e) => {
                        const c = e.target.value;
                        setExpCurrency(c);
                        if (c === "INR") setExpCountry("India");
                        if (c === "THB") setExpCountry("Thailand");
                      }}
                    >
                      {(expPayer === "Aneesh" ? ["INR", "USD"] : ["THB", "USD", "INR"]).map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Amount
                    <input type="number" step="0.01" min="0.01" name="amount" inputMode="decimal" required />
                  </label>
                  <label>
                    Country
                    <select value={expCountry} onChange={(e) => setExpCountry(e.target.value)}>
                      {(expenseMeta?.lists.countries || ["Thailand", "India", "Other"]).map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Category
                    <select name="category" defaultValue={expenseMeta?.lists.categories[0] || "Marketing"}>
                      {(expenseMeta?.lists.categories || ["Marketing", "Travel & Site Visits", "Software & Technology", "Office & Admin"]).map((cat) => (
                        <option key={cat} value={cat}>{cat}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Vendor / Payee
                    <input name="vendor" placeholder="Vendor name" />
                  </label>
                  <label>
                    Purpose *
                    <input name="purpose" placeholder="What was this for?" required />
                  </label>
                  <label>
                    Payment Method
                    <input name="paymentMethod" placeholder="Card / Bank / Cash" />
                  </label>
                  <label>
                    Business Status
                    <select name="businessStatus" defaultValue="Business">
                      {(expenseMeta?.lists.businessStatuses || ["Business", "Needs Review", "Personal"]).map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Payment Status
                    <select name="paymentStatus" defaultValue="Paid">
                      {(expenseMeta?.lists.paymentStatuses || ["Paid", "Unpaid", "Pending"]).map((s) => (
                        <option key={s} value={s}>{s}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Notes
                    <input name="notes" placeholder="Optional notes" />
                  </label>
                  <button type="submit" className={styles.primaryBtn} disabled={saving}>
                    {saving ? "Saving…" : "Submit Expense"}
                  </button>
                </form>
                {expStatus && <p role="status" style={{ fontWeight: 600 }}>{expStatus}</p>}
              </div>

              <div className={styles.overviewSection}>
                {(() => {
                  const visibleEntries =
                    expFilter === "All"
                      ? expenseMeta?.recent || []
                      : expenseMeta?.recentByPayer?.[expFilter] ||
                        (expenseMeta?.recent || []).filter((item) => item.payer === expFilter);
                  return (
                    <>
                      <div className={styles.sectionHeader}>
                        <h3>
                          {expFilter === "All" ? "Recent Entries Across Team" : expFilter + "'s Recent Entries"} ({visibleEntries.length})
                        </h3>
                        <div className={styles.filterPills} role="group" aria-label="Filter expenses by team member">
                          {(["All", "Amit", "Aneesh", "Alaknanda"] as const).map((member) => (
                            <button
                              key={member}
                              type="button"
                              aria-pressed={expFilter === member}
                              onClick={() => setExpFilter(member)}
                            >
                              {member}
                            </button>
                          ))}
                        </div>
                      </div>
                      {!visibleEntries.length ? (
                        <p className={styles.railMuted}>
                          {expFilter === "All" ? "No live entries loaded yet." : "No entries logged by " + expFilter + " yet."}
                        </p>
                      ) : (
                        <div className={styles.tableWrap}>
                          <table>
                            <thead>
                              <tr>
                                <th>Date</th>
                                <th>Payer</th>
                                <th>Category</th>
                                <th>Purpose / Vendor</th>
                                <th>Amount</th>
                                <th>Status</th>
                              </tr>
                            </thead>
                            <tbody>
                              {visibleEntries.map((item) => (
                                <tr key={item.payer + "-" + item.rowNumber}>
                                  <td>{formatDateDMY(item.date) || "—"}</td>
                                  <td><strong>{item.payer}</strong></td>
                                  <td>{item.category}</td>
                                  <td>
                                    {item.purpose}
                                    {item.vendor && <><br /><small>{item.vendor}</small></>}
                                    {item.evidenceUrl && (
                                      <>
                                        <br />
                                        <a href={item.evidenceUrl} target="_blank" rel="noreferrer" style={{ fontSize: "0.78rem" }}>
                                          Receipt ↗
                                        </a>
                                      </>
                                    )}
                                  </td>
                                  <td>
                                    <strong>
                                      {item.currency} {item.amount.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                    </strong>
                                  </td>
                                  <td>
                                    <span className={`${styles.badge} ${item.postingStatus === "Posted" ? styles.badgePaid : styles.badgePartial}`}>
                                      {item.postingStatus || "Pending"}
                                    </span>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            </section>
          )}

          {active === "withholding" && (
            <section className={styles.financePanel}>
              <div className={styles.financeControls}>
                {loading && <p role="status">Syncing tax records…</p>}
                {message && <p role="status">{message}</p>}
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
              </div>
            </section>
          )}


        </div>

        <aside className={styles.insightsRail} aria-label="Financial summary panel">
          <section className={styles.railCard}>
            <div className={styles.railHeader}>
              <h3>Financial Position</h3>
              <span className={styles.railPill}>THB</span>
            </div>
            <dl className={styles.railStats}>
              <div>
                <dt>Total billed</dt>
                <dd>{money(totalExpected)}</dd>
              </div>
              <div>
                <dt>Collected</dt>
                <dd className={styles.textSuccess}>{money(totalReceived)}</dd>
              </div>
              <div>
                <dt>Balance due</dt>
                <dd className={totalOutstanding > BigInt(0) ? styles.textWarning : ""}>{money(totalOutstanding)}</dd>
              </div>
            </dl>
            <div className={styles.progressWrap}>
              <div className={styles.progressLabel}>
                <span>Collection rate</span>
                <strong>{collectionPct}%</strong>
              </div>
              <div className={styles.progressTrack}>
                <div className={styles.progressFill} style={{ width: `${collectionPct}%` }} />
              </div>
            </div>
          </section>

          <section className={styles.railCard}>
            <h3>Action Radar</h3>
            <ul className={styles.radarList}>
              <li>
                <button
                  type="button"
                  onClick={() => {
                    setCollectionView("payment");
                    navigate("collections");
                  }}
                >
                  <span>Open invoices</span>
                  <strong className={openInvoices.length > 0 ? styles.badgeUnpaid : styles.badgePaid}>
                    {openInvoices.length}
                  </strong>
                </button>
              </li>
              <li>
                <button type="button" onClick={() => navigate("withholding")}>
                  <span>Pending WHT certs</span>
                  <strong className={pendingWhtCount > 0 ? styles.badgePartial : styles.badgePaid}>
                    {pendingWhtCount}
                  </strong>
                </button>
              </li>
              <li>
                <button type="button" onClick={() => navigate("expenses")}>
                  <span>Business expenses</span>
                  <strong className={styles.badgeInfo}>Phase 2</strong>
                </button>
              </li>
            </ul>
            {storageInfo && (
              <div className={styles.progressWrap} style={{ marginTop: "0.75rem" }}>
                <div className={styles.progressLabel}>
                  <span>Register storage</span>
                  <strong>{storageInfo.percentUsed}%</strong>
                </div>
                <div className={styles.progressTrack}>
                  <div
                    className={styles.progressFill}
                    style={{ width: `${Math.min(100, storageInfo.percentUsed)}%` }}
                  />
                </div>
              </div>
            )}
          </section>

          <section className={styles.railCard}>
            <div className={styles.railHeader}>
              <h3>Recent Collections</h3>
              <button
                type="button"
                className={styles.railLinkBtn}
                onClick={() => {
                  setCollectionView("payment");
                  navigate("collections");
                }}
              >
                + Log
              </button>
            </div>
            {recentPayments.length === 0 ? (
              <p className={styles.railMuted}>No bank collections recorded yet.</p>
            ) : (
              <ul className={styles.recentList}>
                {recentPayments.map((tx) => (
                  <li key={tx.id}>
                    <div>
                      <strong>{tx.invoiceRef}</strong>
                      <small>{formatInvoiceDate(tx.date) || tx.date}</small>
                    </div>
                    <span>{money(BigInt(tx.amount))}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className={styles.railCard}>
            <h3>Connected Workbooks</h3>
            <div className={styles.railLinks}>
              <a href={salesMasterSheet} target="_blank" rel="noreferrer">
                Sales Master Sheet ↗
              </a>
              <a href={financeMasterSheet} target="_blank" rel="noreferrer">
                Finance &amp; Expenses Ledger ↗
              </a>
            </div>
          </section>
        </aside>
      </div>
          {adminOpen && (
        <div className={styles.drawerBackdrop} onClick={() => setAdminOpen(false)}>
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
                    : "Apps Script register is active."}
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
                  <a href={salesMasterSheet} target="_blank" rel="noreferrer">
                    Open Sales Master Google Sheet ↗
                  </a>
                  <a href={financeMasterSheet} target="_blank" rel="noreferrer">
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
