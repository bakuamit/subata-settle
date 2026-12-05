"use client";

import { useState } from "react";
import {
  baht, blankMatch, categories, cents, formatDMY, matchProblem, net, openItems, remaining, suggestions, totals, transferPeers,
  type BankRow, type Candidate, type Category, type Evidence, type Match, type Month,
} from "./model";
import styles from "./reconciliation.module.css";

const documentRoles = ["Payout statement", "Withholding certificate", "Bill or receipt", "Invoice", "Other evidence"];

type Props = {
  data: Month; row: BankRow; candidates: Candidate[]; update: (match: Match) => void; confirm: (match: Match) => void;
  pair: (id: string) => void; clear: () => void; attach: (file: File, role: string) => void;
  link: (url: string, role: string) => void; preview: (file: Evidence) => void;
};
export function MatchEditor({ data, row, candidates, update, confirm, pair, clear, attach, link, preview }: Props) {
  const [search, setSearch] = useState("");
  const [role, setRole] = useState("Other evidence");
  const [linkInput, setLink] = useState("");
  const [peer, setPeer] = useState("");
  const match = row.match ?? row.draftMatch ?? blankMatch();
  const fixed = !!row.match || data.closed;
  const suggested = suggestions(row, candidates);
  const searchResults = search.trim() ? candidates.filter(candidate => candidate.kind === (net(row) > 0 ? "invoice" : "expense") &&
    [candidate.name, candidate.ref, candidate.date, formatDMY(candidate.date), baht(candidate.amount)].some(f => f.toLowerCase().includes(search.trim().toLowerCase())))
    .slice(0, 12).map(candidate => ({ candidate, reason: ["Manual search result"] })) : suggested;
  const diff = remaining(row, match);
  const peers = transferPeers(row, data.rows);
  const problem = matchProblem(row, match, data.rows);
  const patch = (change: Partial<Match>) => update({ ...match, ...change });

  function add(candidate: Candidate) {
    const allocated = data.rows.filter(r => r.id !== row.id).flatMap(r => r.match?.allocations ?? []).filter(a => a.id === candidate.id);
    const available = candidate.amount - allocated.reduce((sum, a) => sum + a.amount + a.withholding, 0);
    const supported = Math.max(0, candidate.withholding - allocated.reduce((sum, a) => sum + a.withholding, 0));
    const category: Category = candidate.kind === "expense" ? "Contractor / supplier" : candidate.prosper ? "Prosper payout" : "Developer commission";
    patch({
      category,
      note: match.note || `${candidate.name} · ${candidate.ref}`,
      allocations: [...match.allocations, {
        id: candidate.id, ref: candidate.ref, kind: candidate.kind, face: candidate.amount,
        amount: Math.max(0, Math.min(diff, available)), withholding: 0, supported, withholdingLimit: candidate.withholding, certified: !!candidate.certified,
      }],
    });
    setRole(candidate.kind === "expense" ? "Bill or receipt" : candidate.prosper ? "Payout statement" : "Withholding certificate");
  }

  return <div className={styles.editor}>
    <div className={styles.heading}><div><h4>{row.bank} · {formatDMY(row.date)} · THB {baht(net(row))}</h4>
      <p>{row.description || row.reference} · <small>{row.id}</small></p></div>
      {row.match && !data.closed && <button type="button" onClick={clear}>{row.match.peer ? "Unpair transfer" : "Edit confirmed match"}</button>}
    </div>
    <div className={styles.fieldRow}>
      <label>Transaction type<select value={match.category} disabled={fixed} onChange={e => {
        const category = e.target.value as Category;
        if (category === "Bank Loan Return to Director") {
          confirm({
            category,
            note: match.note.trim() || "Bank Loan Return to Director",
            allocations: [],
            documents: [],
          });
          return;
        }
        patch({ category, allocations: category === "Transfer" ? [] : match.allocations });
        setRole(category === "Contractor / supplier" ? "Bill or receipt" : category === "Prosper payout" ? "Payout statement" :
          category === "Developer commission" ? "Withholding certificate" : "Other evidence");
      }}>{categories.map(category => <option key={category}>{category}</option>)}</select></label>
      <label>Explanation or business purpose<input value={match.note} maxLength={500} readOnly={fixed}
        onChange={e => patch({ note: e.target.value })} placeholder="Villa, business purpose or bank reference" /></label>
    </div>
    {match.category === "Transfer" ? (
      row.match ? <p>Paired with {row.match.peer}. Both entries are excluded from income and expense.</p> :
      <div className={styles.fieldRow}><label>Opposite bank entry<select value={peer} onChange={e => setPeer(e.target.value)}>
        <option value="">Choose a reviewed opposite entry</option>
        {peers.map(other => <option key={other.id} value={other.id}>{other.bank} · {formatDMY(other.date)} · {baht(net(other))} · {other.description}</option>)}
      </select></label><button className={styles.primary} type="button" disabled={!peers.some(other => other.id === peer)}
        onClick={() => pair(peer)}>Confirm both bank entries</button>
      {!peers.length && <p className={styles.warning}>Review the opposite entry for the same amount within 3 days in this month.</p>}</div>
    ) : match.category === "Bank Loan Return to Director" ? (
      row.match ? (
        <p className={styles.caption}>Confirmed as Bank Loan Return to Director — no supporting evidence required.</p>
      ) : (
        <>
          <p className={styles.caption}>No supporting evidence is required for Bank Loan Return to Director.</p>
          <div className={styles.actions}>
            <button type="button" className={styles.primary} disabled={!!problem}
              onClick={() => confirm({ ...match, note: match.note.trim() || "Bank Loan Return to Director", allocations: [], documents: [] })}>
              Confirm reconciliation
            </button>
            {problem && <span className={styles.caption}>{problem}</span>}
          </div>
        </>
      )
    ) : <>
      {!fixed && <div className={styles.lookup}>
        <label>Search {net(row) > 0 ? "invoices" : "expenses"}<input value={search} onChange={e => setSearch(e.target.value)}
          placeholder="Reference, counterparty, date or amount" /></label>
        {!searchResults.length && <p className={styles.caption}>No matching records. Try a reference or explain the bank line and attach evidence.</p>}
        {searchResults.length > 0 && <ul className={styles.results}>{searchResults.map(({ candidate, reason }) => {
          const linked = candidate.evidenceUrl ?? candidate.payments?.find(p => p.amount === Math.abs(net(row)) && p.date === row.date)?.evidenceUrl;
          return <li key={candidate.id}><div><strong>{candidate.ref} · {candidate.name}</strong>
            <span>{candidate.date ? formatDMY(candidate.date) : "No date"} · THB {baht(candidate.amount)}{candidate.prosper ? " · 78% owner share" : ""}</span>
            <small>{reason.join(" · ")}</small></div><div className={styles.actions}>
            <button type="button" onClick={() => add(candidate)} disabled={match.allocations.some(a => a.id === candidate.id)}>Allocate</button>
            {candidate.pdfUrl && <button type="button" onClick={() => link(candidate.pdfUrl!, "Invoice")}>Copy invoice PDF</button>}
            {linked && <button type="button" onClick={() => link(linked, candidate.kind === "expense" ? "Bill or receipt" : candidate.prosper ? "Payout statement" : "Other evidence")}>Copy linked evidence</button>}
            </div></li>;
        })}</ul>}
      </div>}
      {match.allocations.length > 0 && <div className={styles.scroll}><table>
        <thead><tr><th>Record</th><th>Cash allocation</th><th>Withholding</th><th>Record remainder¹</th><th /></tr></thead>
        <tbody>{match.allocations.map(a => {
          const other = data.rows.filter(r => r.id !== row.id).flatMap(r => r.match?.allocations ?? [])
            .filter(x => x.id === a.id).reduce((sum, x) => sum + x.amount + x.withholding, 0);
          const change = (field: "amount" | "withholding", amount: number) => patch({
            allocations: match.allocations.map(x => x.id === a.id ? { ...x, [field]: amount } : x),
          });
          return <tr key={a.id}><td>{a.ref}<small> THB {baht(a.face)}</small></td>
            <td><MoneyField label={`Cash for ${a.ref}`} amount={a.amount} fixed={fixed} change={amount => change("amount", amount)} /></td>
            <td><MoneyField label={`Withholding for ${a.ref}`} amount={a.withholding}
              fixed={fixed || match.category !== "Developer commission" || a.supported <= 0} change={amount => change("withholding", amount)} />
              {match.category === "Developer commission" && a.supported > 0 &&
                <small>Up to THB {baht(a.supported)} supported by invoice. {a.withholding > 0 && !a.certified &&
                  !match.documents.some(doc => doc.role === "Withholding certificate") && "Certificate pending."}</small>}
            </td>
            <td>THB {baht(a.face - a.amount - a.withholding - other)}</td>
            <td>{!fixed && <button type="button" onClick={() => patch({ allocations: match.allocations.filter(x => x.id !== a.id) })}>Remove allocation</button>}</td></tr>;
        })}</tbody>
      </table><p className={styles.caption}>¹ After this allocation and other confirmed allocations in this reconciliation month.</p>
      <p className={diff ? styles.warning : styles.caption}>Bank allocation remaining: THB {baht(diff)}</p></div>}
      {match.documents.length > 0 && <ul className={styles.documents}>{match.documents.map(doc =>
        <li key={doc.file.id + doc.role}>
          <button type="button" onClick={() => preview(doc.file)}>{doc.role} · {doc.file.name}</button>
          {!fixed && <button type="button" onClick={() => patch({ documents: match.documents.filter(d => d !== doc) })}>Remove link</button>}
        </li>)}</ul>}
      {!fixed && <>
        <div className={styles.fieldRow}>
          <label>Evidence type<select value={role} onChange={e => setRole(e.target.value)}>
            {documentRoles.map(doc => <option key={doc}>{doc}</option>)}
          </select></label>
          <label className={styles.pick}>Upload evidence<input aria-label="Upload evidence" type="file" accept=".pdf,.png,.jpg,.jpeg,.webp,.csv,.xlsx"
            onChange={e => { const file = e.target.files?.[0]; if (file) attach(file, role); e.target.value = ""; }} /></label>
          <label>Google Drive document link<input value={linkInput} onChange={e => setLink(e.target.value)} /></label>
          <button type="button" disabled={!linkInput.trim()} onClick={() => link(linkInput, role)}>Copy into month</button>
        </div>
        <div className={styles.actions}><button type="button" className={styles.primary} disabled={!!problem}
          onClick={() => confirm(match)}>Confirm reconciliation</button>{problem && <span className={styles.caption}>{problem}</span>}</div>
      </>}
    </>}
  </div>;
}

function MoneyField({ label, amount, fixed, change }: { label: string; amount: number; fixed: boolean; change: (value: number) => void }) {
  const [draft, setDraft] = useState<string>();
  return <input aria-label={label} inputMode="decimal" readOnly={fixed} value={draft ?? baht(amount)}
    onFocus={() => setDraft(amount ? baht(amount) : "")}
    onBlur={() => setDraft(undefined)}
    onChange={e => {
      setDraft(e.target.value);
      change(cents(e.target.value) ?? (e.target.value ? -1 : 0));
    }} />;
}

export function ReconciliationList({ data, active, select, onAutoMatch, invoices = [], onRefreshInvoices, refreshingInvoices, children }: {
  data: Month; active: string; select: (id: string) => void; onAutoMatch?: () => void;
  invoices?: Candidate[]; onRefreshInvoices?: () => void; refreshingInvoices?: boolean;
  children: React.ReactNode;
}) {
  const [filter, setFilter] = useState("All");
  const reviewed = data.rows.filter(row => row.reviewed && (filter === "All" || row.bank === filter));
  const open = openItems(data);
  const sum = totals(data);
  const unmatchedCount = data.rows.filter(row => row.reviewed && !row.match && !row.draftMatch).length;
  const invoiceSummary = invoices.length > 0
    ? invoices.slice(0, 6).map(inv => `${inv.ref} (THB ${baht(inv.amount)})`).join(", ") + (invoices.length > 6 ? ` +${invoices.length - 6} more` : "")
    : "None loaded yet";
  return <section className={styles.panel} aria-labelledby="reconcile-heading">
    <div className={styles.heading}><div><h3 id="reconcile-heading">Reconcile bank lines</h3>
      <p>Known invoices, expenses, bank fees and director loan returns match automatically. Click Open line to review or explain any row.</p>
      <p className={styles.caption}>Subata Settle invoices ready for matching ({invoices.length}): {invoiceSummary}</p></div>
      <div className={styles.actions}>
        {onRefreshInvoices && (
          <button type="button" disabled={refreshingInvoices} onClick={onRefreshInvoices}>
            {refreshingInvoices ? "Refreshing invoices…" : "Refresh invoices"}
          </button>
        )}
        {!data.closed && onAutoMatch && unmatchedCount > 0 && (
          <button type="button" onClick={onAutoMatch}>Auto-match remaining ({unmatchedCount})</button>
        )}
        <label>Bank filter<select value={filter} onChange={e => setFilter(e.target.value)}>
          <option value="All">Both banks</option><option>BBL</option><option>UOB</option>
        </select></label>
      </div>
    </div>
    <dl className={styles.metrics}>
      <div><dt>Reviewed credits</dt><dd>THB {baht(sum.credit)}</dd></div>
      <div><dt>Reviewed debits</dt><dd>THB {baht(sum.debit)}</dd></div>
      <div><dt>Confirmed income</dt><dd>THB {baht(sum.income)}</dd></div>
      <div><dt>Confirmed expenses</dt><dd>THB {baht(sum.expense)}</dd></div>
      <div><dt>Unmatched movements</dt><dd>THB {baht(sum.unmatched)}</dd></div>
    </dl>
    {!reviewed.length ? <p className={styles.caption}>Upload a CSV statement on Bank sources (or confirm rows in Review) first.</p> :
      <div className={styles.scroll}><table><thead><tr>
        <th>Bank</th><th>Date</th><th>Bank description</th><th>Net THB</th><th>Status</th><th>Matched to / Note</th><th />
      </tr></thead><tbody>{reviewed.map(row => {
        const activeMatch = row.match ?? row.draftMatch;
        const summary = activeMatch?.note || activeMatch?.allocations.map(a => a.ref).join(", ") || "";
        return <tr key={row.id}>
          <td>{row.bank}</td><td>{formatDMY(row.date)}</td><td>{row.description || row.reference}</td><td>{baht(net(row))}</td>
          <td>{row.match ? `Matched · ${row.match.category}` : row.draftMatch ? "Draft match" : "Unmatched"}</td>
          <td>{summary || "—"}</td>
          <td><button type="button" aria-pressed={active === row.id} onClick={() => select(row.id)}>Open line</button></td>
        </tr>;
      })}</tbody></table></div>}
    {children}
    <h4>Open items across both banks ({open.length})</h4>
    {!open.length ? <p className={styles.caption}>No open items in the current draft.</p> :
      <div className={styles.scroll}><table><thead><tr><th>Bank</th><th>Bank line</th><th>Issue</th></tr></thead>
        <tbody>{open.map(({ row, issue }) => <tr key={row.id + issue}><td>{row.bank}</td>
          <td>{row.reviewed ? <button type="button" onClick={() => select(row.id)}>{formatDMY(row.date)} · {row.description || row.reference}</button> :
            `${row.date ? formatDMY(row.date) : "Undated"} · ${row.description || row.reference || "Pending row"}`}</td><td>{issue}</td></tr>)}</tbody>
      </table></div>}
  </section>;
}
