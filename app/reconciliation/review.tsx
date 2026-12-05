"use client";

import type { ClipboardEvent, ReactNode } from "react";
import { balanceIssues, banks, overlaps, rowProblem, type Bank, type BankRow, type Month, type Statement } from "./model";
import { imageMimes, sourceAccept } from "./drive";
import styles from "./reconciliation.module.css";

export type LocalFile = { file: File; url: string };
export const bankName: Record<Bank, string> = { BBL: "Bangkok Bank (BBL)", UOB: "UOB" };

type SourceProps = {
  data: Month; files: Record<string, LocalFile>; previews: Record<string, string>;
  add: (bank: Bank, files: File[], replace?: Statement) => void;
  remove: (file: Statement) => void;
  preview: (file: Statement) => void;
  scan: (file: Statement) => void;
  view: (key: string) => void;
  setAccount: (bank: Bank, change: Partial<Month["accounts"][Bank]>) => void;
};

export function BankSources({ data, files, previews, add, remove, preview, scan, view, setAccount }: SourceProps) {
  function paste(event: ClipboardEvent, bank: Bank) {
    if (data.closed || data.accounts[bank].inactive) return;
    const items = Array.from(event.clipboardData.items).filter(item => imageMimes.includes(item.type))
      .map(item => item.getAsFile()).filter(Boolean);
    const images = items.length ? items : Array.from(event.clipboardData.files).filter(file => imageMimes.includes(file.type));
    if (!images.length) return;
    event.preventDefault();
    add(bank, images);
  }

  function picker(label: string, callback: (files: File[]) => void, multiple = false) {
    return <label className={styles.pick}>{label}
      <input type="file" aria-label={label} accept={sourceAccept} multiple={multiple}
        onChange={e => { callback(Array.from(e.target.files ?? [])); e.target.value = ""; }} />
    </label>;
  }

  return <div className={styles.bankGrid}>
    {banks.map(bank => {
      const account = data.accounts[bank];
      const statements = data.statements.filter(s => s.bank === bank);
      return <section key={bank} className={styles.bank} aria-label={bankName[bank]}>
        <h3>{bankName[bank]}</h3>
        <label className={styles.check}><input type="checkbox" checked={account.inactive}
          disabled={data.closed || (!account.inactive && data.rows.some(row => row.bank === bank))}
          onChange={e => setAccount(bank, { inactive: e.target.checked, verified: false, opening: "", closing: "" })} />
          No activity this month
        </label>
        {!account.inactive && !data.closed && <div role="region" aria-label={`Paste screenshots for ${bankName[bank]}`} tabIndex={0}
            className={styles.paste} onPaste={e => paste(e, bank)}>
            <strong>Paste bank screenshots here</strong>
            <span>Click here, then press Ctrl+V or ⌘V.</span>
            {picker(`Upload screenshot, PDF, CSV or Excel for ${bank}`, uploaded => add(bank, uploaded), true)}
          </div>}
          {!!statements.length && <ul className={styles.sources}>
            {statements.map(statement => {
              const local = files[statement.key];
              const url = local?.url ?? previews[statement.key];
              const mime = local?.file.type ?? statement.evidence?.mime;
              const name = local?.file.name ?? statement.evidence?.name;
              return <li key={statement.key}>
                {url && imageMimes.includes(mime) && <button type="button" onClick={() => view(statement.key)}
                  aria-label={`View ${name}`} className={styles.thumb}><img src={url} alt={name} /></button>}
                <div className={styles.sourceName}><strong>{name}</strong>
                  <span>{statement.evidence ? "Saved to Drive" : "Waiting for Drive save"}</span>
                </div>
                <div className={styles.actions}>
                  <button type="button" onClick={() => preview(statement)}>View original</button>
                  {!data.closed && !account.inactive && imageMimes.includes(mime) && <button type="button" onClick={() => scan(statement)}>Read with OCR</button>}
                  {!data.closed && !account.inactive && picker("Replace", uploaded => add(bank, uploaded, statement))}
                  {!data.closed && <button type="button" onClick={() => remove(statement)}>Remove</button>}
                </div>
              </li>;
            })}
          </ul>}
          {!account.inactive && <>
          <div className={styles.fieldRow}>
            <label>Opening balance<input inputMode="decimal" value={account.opening} disabled={data.closed}
              onChange={e => setAccount(bank, { opening: e.target.value, verified: false })} placeholder="If visible" /></label>
            <label>Closing balance<input inputMode="decimal" value={account.closing} disabled={data.closed}
              onChange={e => setAccount(bank, { closing: e.target.value, verified: false })} placeholder="If visible" /></label>
          </div>
          {(() => {
            const hasReviewed = data.rows.some(r => r.bank === bank && r.reviewed);
            const canVerify = !data.closed && statements.length > 0 && hasReviewed;
            return <>
              <label className={styles.check}><input type="checkbox" checked={account.verified}
                disabled={!canVerify}
                onChange={e => setAccount(bank, { verified: e.target.checked })} />
                I checked the statement covers the entire month
              </label>
              {!data.closed && !canVerify && (
                <p className={styles.caption}>
                  {statements.length === 0
                    ? "Upload a CSV or screenshot for this bank first to enable this check."
                    : "Run Read with OCR and confirm at least one row in Review (or upload a CSV) to enable this check."}
                </p>
              )}
              {!account.verified && <p className={styles.warning}>Full-month coverage needs verification before closing.</p>}
            </>;
          })()}
          {account.verified && !account.opening && !account.closing && !data.rows.some(r => r.bank === bank && r.reviewed && r.balance) &&
            <p className={styles.caption}>No visible balances to compare.</p>}
          {balanceIssues(data, bank).map((issue, i) => <p className={styles.warning} key={i}>{issue}</p>)}
        </>}
      </section>;
    })}
  </div>;
}

type ReviewProps = {
  month: string; data: Month; add: (bank: Bank) => void; patch: (id: string, edit: Partial<BankRow>) => void;
  approve: (row: BankRow) => void; approveAll: () => void; remove: (row: BankRow) => void; revise: (row: BankRow) => void;
  move: (row: BankRow, delta: number) => void; selectSource: (key: string) => void;
  sourceName: (key: string) => string; selectedSource: string; original: ReactNode;
};

export function StatementReview({ month, data, add, patch, approve, approveAll, remove, revise, move, selectSource,
  sourceName, selectedSource, original }: ReviewProps) {
  const potentialOverlap = overlaps(data.rows);
  const readyCount = data.rows.filter(row => !row.reviewed && !rowProblem(row, month) && (!potentialOverlap.has(row.id) || row.overlapReviewed)).length;
  return <section className={styles.panel} aria-labelledby="review-heading">
    <div className={styles.heading}><div><h3 id="review-heading">Review bank entries</h3>
      <p>CSV/Excel rows auto-confirm on import. For screenshots or edits, review each row and confirm.</p></div>
      {!data.closed && <div className={styles.actions}>
        {readyCount > 0 && <button type="button" className={styles.primary} onClick={approveAll}>Confirm all valid rows ({readyCount})</button>}
        {banks.map(bank => <button key={bank} type="button"
          disabled={data.accounts[bank].inactive} onClick={() => add(bank)}>Add {bank} row</button>)}
      </div>}
    </div>
    {original}
    {data.rows.length === 0 ? <p className={styles.caption}>Paste a screenshot, import a statement or add a row to begin.</p> :
      <div className={styles.scroll}><table className={styles.reviewTable}>
        <thead><tr>{["Bank / source", "Date", "Description / reference", "Debit", "Credit", "Balance", "Review"].map(item => <th key={item} scope="col">{item}</th>)}</tr></thead>
        <tbody>{data.rows.map(row => {
          const warning = potentialOverlap.has(row.id);
          const error = rowProblem(row, month);
          const fixed = row.reviewed || data.closed;
          return <tr key={row.id} className={selectedSource && row.source === selectedSource ? styles.highlight : ""}>
            <td><strong>{row.bank}</strong>
              <select aria-label="Source" value={row.source} disabled={fixed} onChange={e => patch(row.id, { source: e.target.value, overlapReviewed: false })}>
                <option value="">Manual row</option>{data.statements.filter(s => s.bank === row.bank).map(s =>
                  <option key={s.key} value={s.key}>{sourceName(s.key)}</option>)}
              </select>
              {row.source && <button type="button" onClick={() => selectSource(row.source)}>View source</button>}
            </td>
            <td><input aria-label="Transaction date" type="date" value={row.date} min={month + "-01"}
              readOnly={fixed} onChange={e => patch(row.id, { date: e.target.value })} /></td>
            <td><input aria-label="Description" value={row.description} maxLength={240} readOnly={fixed}
              onChange={e => patch(row.id, { description: e.target.value })} placeholder="Description" />
              <input aria-label="Bank reference" value={row.reference} maxLength={180} readOnly={fixed}
                onChange={e => patch(row.id, { reference: e.target.value })} placeholder="Reference" /></td>
            {(["debit", "credit", "balance"] as const).map(col => <td key={col}><input aria-label={col}
              value={row[col]} inputMode="decimal" maxLength={24} readOnly={fixed}
              onChange={e => patch(row.id, { [col]: e.target.value })} /></td>)}
            <td>
              {warning && <p className={styles.warning}>Possible overlap across screenshots</p>}
              {!fixed && warning && <label className={styles.check}><input type="checkbox" checked={!!row.overlapReviewed}
                onChange={e => patch(row.id, { overlapReviewed: e.target.checked })} /> Keep as a separate transaction</label>}
              {!fixed && row.flagged && <label className={styles.check}><input type="checkbox" checked={false}
                onChange={() => patch(row.id, { flagged: false })} /> Unreadable values checked</label>}
              {!fixed && error && !row.flagged && <p className={styles.caption}>{error}</p>}
              <div className={styles.actions}>
                {row.reviewed ? <span>Reviewed</span> : <button type="button" className={styles.primary}
                  onClick={() => approve(row)} disabled={!!error || (warning && !row.overlapReviewed)}>Confirm bank row</button>}
                {row.reviewed && !data.closed && <button type="button" onClick={() => revise(row)}>Correct</button>}
                {!data.closed && <>
                  <button type="button" onClick={() => remove(row)} aria-label="Remove bank row">Remove</button>
                  <button type="button" onClick={() => move(row, -1)} aria-label="Move bank row up">↑</button>
                  <button type="button" onClick={() => move(row, 1)} aria-label="Move bank row down">↓</button>
                </>}
              </div>
            </td>
          </tr>;
        })}</tbody>
      </table></div>}
  </section>;
}
