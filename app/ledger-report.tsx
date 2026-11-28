"use client";

import { useEffect, useRef, useState } from "react";
import { money, type LedgerRow } from "./finance-model";
import { formatInvoiceDate } from "./invoice-format";
import { profiles } from "./vendors";
import styles from "./preview.module.css";

export function ledgerTotals(rows: LedgerRow[]) {
  return rows.reduce(
    (sum, row) => ({
      billed: sum.billed + BigInt(row.expected),
      received: sum.received + row.received,
      outstanding: sum.outstanding + (row.balance > 0 ? row.balance : BigInt(0)),
      excess: sum.excess + (row.balance < 0 ? -row.balance : BigInt(0)),
    }),
    { billed: BigInt(0), received: BigInt(0), outstanding: BigInt(0), excess: BigInt(0) }
  );
}

export function collectionRate(received: bigint, billed: bigint) {
  return billed > 0 ? Number((received * BigInt(1000) + billed / BigInt(2)) / billed) / 10 : 0;
}

export function LedgerReport({
  rows,
  loading,
  warning,
  onRecordPayment,
}: {
  rows: LedgerRow[];
  loading: boolean;
  warning: string;
  onRecordPayment?: (reference: string) => void;
}) {
  const [developer, setDeveloper] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [single, setSingle] = useState(false);
  const report = useRef<HTMLDivElement>(null);
  const invalid = Boolean(from && to && from > to);
  const filtered = rows.filter(
    (row) =>
      (!developer || row.developerName === developer) &&
      ((!from && !to) ||
        (/^\d{4}-\d{2}-\d{2}$/.test(row.date) && (!from || row.date >= from) && (!to || row.date <= to)))
  );
  const developers = [
    ...new Set([
      ...Object.entries(profiles)
        .filter(([k]) => k !== "other")
        .map(([, v]) => v.name),
      ...rows.map((row) => row.developerName),
    ]),
  ].sort();
  const totals = ledgerTotals(filtered);
  const rate = collectionRate(totals.received, totals.billed);

  useEffect(() => {
    function prepare() {
      const node = report.current;
      if (!node || !single) return;
      node.classList.add(styles.measureLedger);
      const height = node.getBoundingClientRect().height;
      node.classList.remove(styles.measureLedger);
      node.style.setProperty("--ledger-scale", String(Math.min(1, (185 * 96) / 25.4 / Math.max(height, 1))));
    }
    function reset() {
      report.current?.style.removeProperty("--ledger-scale");
    }
    window.addEventListener("beforeprint", prepare);
    window.addEventListener("afterprint", reset);
    return () => {
      window.removeEventListener("beforeprint", prepare);
      window.removeEventListener("afterprint", reset);
    };
  }, [single]);

  return (
    <>
      <div className={styles.financeControls}>
        <h2>Invoice Ledger</h2>
        <div className={styles.financeForm}>
          <label>
            Developer
            <select value={developer} onChange={(e) => setDeveloper(e.target.value)}>
              <option value="">All developers</option>
              {developers.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          <label>
            Invoice date from
            <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label>
            Invoice date to
            <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
          </label>
          <label>
            Print layout
            <select value={single ? "single" : "pages"} onChange={(e) => setSingle(e.target.value === "single")}>
              <option value="pages">A4 · fit width</option>
              <option value="single">A4 · fit on one page</option>
            </select>
          </label>
          <button type="button" disabled={loading || invalid || !filtered.length} onClick={() => window.print()}>
            Print / Save PDF
          </button>
        </div>
      </div>
      <div className={single ? styles.singlePageLedger : undefined}>
        <div ref={report} className={styles.ledgerReport}>
          <h2>Subata Settle · Invoice ledger</h2>
          <p>
            {developer || "All developers"} · {from ? "From " + formatInvoiceDate(from) : ""}
            {from && to ? " " : ""}
            {to ? "Through " + formatInvoiceDate(to) : ""}
            {!from && !to && "All invoice dates"} · {filtered.length} invoice{filtered.length === 1 ? "" : "s"}
          </p>
          {warning && <p>{warning}</p>}
          <div className={styles.financeMetrics}>
            <div className={styles.primaryMetric}>
              Total billed (THB)<strong>{money(totals.billed)}</strong>
            </div>
            <div>
              Bank received (THB)<strong>{money(totals.received)}</strong>
            </div>
            <div>
              Outstanding balance (THB)<strong>{money(totals.outstanding)}</strong>
            </div>
            <div>
              Overpayments (THB)<strong>{money(totals.excess)}</strong>
            </div>
            <div>
              Collection rate<strong>{rate.toFixed(1)}%</strong>
            </div>
          </div>
          {invalid ? (
            <p role="alert">Choose an end date on or after the start date.</p>
          ) : !filtered.length ? (
            <p>{loading ? "Loading invoices…" : "No invoices match this selection."}</p>
          ) : (
            <div className={styles.tableWrap}>
              <table>
                <thead>
                  <tr>
                    <th>Invoice / date</th>
                    <th>Developer / customer</th>
                    <th>Expected bank amount</th>
                    <th>Bank received</th>
                    <th>Position</th>
                    <th>WHT certificate</th>
                    {onRecordPayment && <th className={styles.noPrint}>Action</th>}
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((row) => {
                    const statusBadge =
                      row.balance === BigInt(0)
                        ? styles.badgePaid
                        : row.balance < 0
                        ? styles.badgeInfo
                        : row.received > BigInt(0)
                        ? styles.badgePartial
                        : styles.badgeUnpaid;
                    return (
                      <tr key={row.reference}>
                        <td>
                          <strong>{row.reference}</strong>
                          <br />
                          {formatInvoiceDate(row.date) || row.date || "Undated"}
                          <br />
                          <small>{row.fromMaster ? "Sales Master" : "Settle invoice"}</small>
                        </td>
                        <td>
                          {row.developerName}
                          {row.customer && row.developerName !== row.customer && (
                            <>
                              <br />
                              <small>{row.customer}</small>
                            </>
                          )}
                        </td>
                        <td>{money(BigInt(row.expected))}</td>
                        <td>
                          {money(row.received)}
                          {row.unposted > 0 && (
                            <>
                              <br />
                              <small>Unposted {money(row.unposted)}</small>
                            </>
                          )}
                        </td>
                        <td>
                          <span className={`${styles.badge} ${statusBadge}`}>
                            {row.balance === BigInt(0)
                              ? "Paid"
                              : row.balance > 0
                              ? "Due " + money(row.balance)
                              : "Overpaid " + money(-row.balance)}
                          </span>
                        </td>
                        <td>
                          {row.certificateDate
                            ? formatInvoiceDate(row.certificateDate)
                            : BigInt(row.withholding)
                            ? "Pending"
                            : "No WHT recorded"}
                        </td>
                        {onRecordPayment && (
                          <td className={styles.noPrint}>
                            {row.balance > BigInt(0) ? (
                              <button
                                type="button"
                                className={styles.inlineActionBtn}
                                onClick={() => onRecordPayment(row.reference)}
                              >
                                Record payment
                              </button>
                            ) : (
                              <small>Settled</small>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className={styles.ledgerTotals}>
                  <tr>
                    <th scope="row" colSpan={2}>Totals</th>
                    <td>{money(totals.billed)}</td>
                    <td>{money(totals.received)}</td>
                    <td>
                      Due {money(totals.outstanding)}
                      <br />
                      Overpaid {money(totals.excess)}
                    </td>
                    <td />
                    {onRecordPayment && <td className={styles.noPrint} />}
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
