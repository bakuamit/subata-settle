"use client";

import { useEffect, useState, useTransition } from "react";
import { formatAmount } from "./amounts";
import { invoiceTotals } from "./finance-model";
import { openEditableInvoices, saveEditableInvoice, deleteDraft, deleteTestInvoice } from "./history-actions";
import type { EditableInvoice, EncryptedInvoice, InvoiceCopy } from "./history-types";
import { formatInvoiceDate } from "./invoice-format";
import styles from "./preview.module.css";

const prefix = "subata-settle.invoice.";
const pageSize = 20;

export function savedOnDevice() {
  const items: EncryptedInvoice[] = [];
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(prefix)) continue;
    try {
      const copy = JSON.parse(localStorage.getItem(key) ?? "null") as EncryptedInvoice | null;
      if (copy?.token) items.push(copy);
    } catch {
      // A damaged browser record should not hide the rest of the history.
    }
  }
  return items.sort((a, b) => b.savedAt - a.savedAt);
}

export function updateLocalInvoiceRecord(record?: EncryptedInvoice) {
  if (!record) return;
  try {
    localStorage.setItem(prefix + record.id, JSON.stringify(record));
  } catch {
    // Shared storage remains authoritative if browser storage is full.
  }
}

export async function saveToInvoiceHistory(copy: InvoiceCopy) {
  const { record, shared, error } = await saveEditableInvoice(copy);
  if (!record) throw new Error(error || "Could not save this draft.");
  try {
    const key = prefix + record.id;
    const previous = JSON.parse(localStorage.getItem(key) ?? "null") as EncryptedInvoice | null;
    if (!previous?.issued || copy.invoiceNo) localStorage.setItem(key, JSON.stringify(record));
  } catch {
    if (!shared) throw new Error("The browser could not store this invoice. Keep this page open and retry.");
  }
  return shared ? "Saved to shared Invoice History." : "Saved to Invoice History on this browser.";
}

export function InvoiceHistoryPanel({ onOpen, series, refreshSignal = 0, onChanged }: {
  onOpen: (record: EditableInvoice, reuse: boolean, print?: boolean) => void;
  series?: "sales" | "prosper";
  refreshSignal?: number;
  onChanged?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [pending, startTransition] = useTransition();
  const [items, setItems] = useState<EditableInvoice[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [fetched, setFetched] = useState(0);
  const [more, setMore] = useState(false);
  const [shared, setShared] = useState(false);
  const [problem, setProblem] = useState("");

  useEffect(() => {
    setExpanded(false);
  }, [series]);

  function load(reset: boolean) {
    setProblem("");
    startTransition(async () => {
      try {
        const stored = savedOnDevice();
        const offset = reset ? 0 : fetched;
        const response = await openEditableInvoices(stored.slice(offset, offset + pageSize), reset || shared);
        setShared(response.shared);
        setItems(current => {
          const byId = new Map((reset ? [] : current).map(record => [record.id, record]));
          for (const record of response.records) byId.set(record.id, record);
          return [...byId.values()].sort((a, b) => b.savedAt - a.savedAt);
        });
        setLoaded(true);
        setFetched(offset + pageSize);
        setMore(stored.length > offset + pageSize);
        if (stored.length && !response.records.length) setProblem("Could not open the saved copies. Unlock Settle again and retry.");
      } catch {
        setProblem("Could not load invoice history. Try refreshing.");
      }
    });
  }

  useEffect(() => {
    load(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshSignal]);

  const visibleItems = series ? items.filter(record => record.series === series) : items;
  const baseHeading = series === "prosper"
    ? "Saved Invoices · Property Management"
    : series === "sales"
      ? "Saved Invoices · Developer Sales"
      : "Invoice History";
  const heading = loaded ? `${baseHeading} (${visibleItems.length})` : baseHeading;
  const emptyLabel = series === "prosper"
    ? "No saved property management invoices yet."
    : series === "sales"
      ? "No saved developer invoices yet."
      : "No saved invoices yet.";

  return (
    <section
      className={`${styles.historyPanel} ${series === "prosper" ? styles.prosperHistoryPanel : ""}`}
      aria-label={baseHeading}
    >
      <div className={styles.historyHeader}>
        <button type="button" aria-expanded={expanded} onClick={() => {
          if (!expanded) load(true);
          setExpanded(!expanded);
        }}>{heading}</button>
        {expanded && (
          <button type="button" disabled={pending} onClick={() => load(true)}>
            {pending ? "Refreshing…" : "Refresh list"}
          </button>
        )}
      </div>
      {expanded && <>
        <p>{shared ? "Shared invoice history" : "Saved on this browser"}</p>
        <p>Open any saved invoice to view, print, or edit &amp; overwrite it in place (keeping only the latest version). Copy starts a separate draft for a new invoice.</p>
        {pending && <p role="status">Loading saved invoices…</p>}
        {problem && <p role="alert">{problem}</p>}
        {!pending && !problem && visibleItems.length === 0 && <p>{emptyLabel}</p>}
        {visibleItems.length > 0 && <ul className={styles.historyList}>
          {visibleItems.map(record => {
            const periodLabel = record.series === "prosper" && record.period?.start && record.period?.end
              ? `${formatInvoiceDate(record.period.start)} – ${formatInvoiceDate(record.period.end)}`
              : "";
            const title = record.series === "prosper"
              ? ["Prosper Hospitality", periodLabel].filter(Boolean).join(" · ")
              : [record.details.client || record.billTo, record.details.unit].filter(Boolean).join(" · ") || "Sales invoice";
            const date = formatInvoiceDate(record.series === "prosper" ? record.date : record.details.date);
            const gross = invoiceTotals(record).gross;
            const amountLabel = gross > BigInt(0) ? `฿${formatAmount(gross)}` : "";
            return (
              <li key={record.id}>
                <div><strong>{title}</strong><br /><small>{[record.invoiceNo || "Draft", date, amountLabel].filter(Boolean).join(" · ")}</small></div>
                <div className={styles.historyActions}>
                  <button type="button" onClick={() => { onOpen(record, false); setExpanded(false); }}>
                    {record.invoiceNo ? "Open / edit saved invoice" : "Open / edit draft"}
                  </button>
                  <button type="button" onClick={() => { onOpen(record, false, true); setExpanded(false); }}>
                    {record.invoiceNo ? "Print / Save PDF" : "Print draft / Save PDF"}
                  </button>
                  {record.invoiceNo && <button type="button" disabled={pending} onClick={() => {
                    if (!window.confirm("Delete test invoice " + record.invoiceNo + "? Confirm it was only a test and has not been sent to the vendor. It will leave active history, taxes and ledger. Its number stays reserved in the audit record.")) return;
                    startTransition(async () => { try { const res = await deleteTestInvoice(record); if (res.error) throw Error(res.error); localStorage.removeItem(prefix + record.id); setItems(items => items.filter(x => x.id !== record.id)); onChanged?.(); } catch (e) { setProblem((e as Error).message); } });
                  }}>Delete test invoice</button>}
                  {!record.invoiceNo && <button type="button" disabled={pending} onClick={() => {
                    const msg = record.series === "prosper"
                      ? "Delete this property management draft?"
                      : "Delete this draft? The underlying sale will be retained.";
                    if (!window.confirm(msg)) return;
                    startTransition(async () => { try { const res = await deleteDraft(record); if (res.error) throw Error(res.error); localStorage.removeItem(prefix + record.id); setItems(items => items.filter(x => x.id !== record.id)); onChanged?.(); } catch (e) { setProblem((e as Error).message); } });
                  }}>Delete draft</button>}
                  <button type="button" onClick={() => { onOpen(record, true); setExpanded(false); }}>
                    {record.series === "prosper" ? "Copy for new invoice" : "Copy for new sale"}
                  </button>
                </div>
              </li>
            );
          })}
        </ul>}
        {more && <button type="button" disabled={pending} onClick={() => load(false)}>Load more</button>}
      </>}
    </section>
  );
}
