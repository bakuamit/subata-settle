"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getReconciliationExpenses } from "../expense-sync";
import { expenseCandidates } from "./candidates";
import { drive, driveId, imageMimes, readEvidence, uploadEvidence } from "./drive";
import { BankSources, StatementReview, type LocalFile } from "./review";
import { MatchEditor, ReconciliationList } from "./matching";
import {
  autoReconcile, blankMatch, blankMonth, blankRow, closeProblems, inferredBalances, openItems, overlaps, previousMonth, rowProblem, transferPeers,
  type Bank, type BankRow, type Candidate, type Evidence, type Match, type Month, type Statement,
} from "./model";
import styles from "./reconciliation.module.css";

type Phase = "sources" | "review" | "match";
const initial = blankMonth;
type LoadResult = { version: number; data: Month | null };
type PendingDocument = { file: File; key: string; role: string; rowId: string };
const localFile = (file: File) => ({ file, url: URL.createObjectURL(file) });
const messageFor = (error: unknown) => error instanceof Error ? error.message : "The operation did not finish.";

export function BankReconciliation({
  today,
  invoices,
  invoiceNotice,
  onRefreshInvoices,
  refreshingInvoices,
}: {
  today: string;
  invoices: Candidate[];
  invoiceNotice: string;
  onRefreshInvoices?: () => void;
  refreshingInvoices?: boolean;
}) {
  const [month, setMonth] = useState(() => previousMonth(today));
  const [data, setData] = useState(initial);
  const [files, setFiles] = useState<Record<string, LocalFile>>({});
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [phase, setPhase] = useState<Phase>("sources");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [dirty, setDirty] = useState(false);
  const [selectedSource, setSelectedSource] = useState("");
  const [selectedRow, setSelectedRow] = useState("");
  const [expenses, setExpenses] = useState<Candidate[]>([]);
  const [expensesLoadedMonth, setExpensesLoadedMonth] = useState("");
  const [expenseNotice, setExpenseNotice] = useState("");
  const [pendingDoc, setPendingDoc] = useState<PendingDocument>();
  const [redo, setRedo] = useState<"save" | "close" | "reopen" | "">("");
  const version = useRef(0);
  const lastSave = useRef<{ fingerprint: string; key: string }>(undefined);
  const lastAutoKey = useRef("");
  const working = useRef(false);
  const urls = useRef(new Set<string>());
  const attachURL = (url: string) => { urls.current.add(url); return url; };
  const revoke = useCallback(() => {
    urls.current.forEach(url => URL.revokeObjectURL(url));
    urls.current.clear();
  }, []);
  useEffect(() => revoke, [revoke]);
  useEffect(() => {
    if (!dirty && !pendingDoc) return;
    const protect = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [dirty, pendingDoc]);

  const withTask = useCallback(async (label: string, task: () => Promise<void>) => {
    if (working.current) return;
    working.current = true;
    setBusy(label);
    setError("");
    setStatus("");
    try {
      await task();
    } catch (err) {
      setError(messageFor(err));
    } finally {
      working.current = false;
      setBusy("");
    }
  }, []);

  const load = useCallback(async (next: string) => {
    await withTask("Loading Google draft…", async () => {
      const result = await drive<LoadResult>("reconLoad", next);
      version.current = result.version;
      lastSave.current = undefined;
      lastAutoKey.current = "";
      setData(result.data ?? initial());
      setStatus(result.version ? `Loaded Google revision ${result.version}.` : "Ready for bank statements.");
    });
  }, [withTask]);

  useEffect(() => { void load(month); }, [load, month]);
  useEffect(() => {
    if (phase !== "match") return;
    let active = true;
    setExpenseNotice("Loading Finance Master expenses…");
    getReconciliationExpenses(month).then(result => {
      if (!active) return;
      setExpenses(expenseCandidates(result.expenses));
      setExpensesLoadedMonth(month);
      setExpenseNotice(result.notice);
    }).catch(() => {
      if (active) {
        setExpensesLoadedMonth(month);
        setExpenseNotice("Finance Master expenses could not be loaded. You can still explain the line and attach evidence.");
      }
    });
    return () => { active = false; };
  }, [month, phase]);

  const runAutoMatch = useCallback((silent = false) => {
    if (data.closed) return;
    const allCandidates = [...invoices, ...expenses];
    const result = autoReconcile(data.rows, allCandidates);
    if (result.matchedCount > 0) {
      setData(current => ({ ...current, rows: autoReconcile(current.rows, allCandidates).rows }));
      setDirty(true);
      setRedo("");
      setStatus(`Auto-matched ${result.matchedCount} bank line(s) from your invoices, expenses, transfers, and bank descriptions.`);
    } else if (!silent) {
      setStatus("No additional automatic matches found. Open any unmatched line to explain or attach evidence.");
    }
  }, [data.closed, data.rows, expenses, invoices]);

  useEffect(() => {
    if (phase !== "match" || data.closed || expensesLoadedMonth !== month) return;
    const unmatchedIds = data.rows.filter(r => r.reviewed && !r.match && !r.draftMatch).map(r => r.id).join(",");
    if (!unmatchedIds) return;
    const invoiceKey = invoices.map(inv => `${inv.id}:${inv.amount}:${inv.date}:${inv.received ?? ""}:${inv.payments?.length ?? 0}`).join(";");
    const key = `${month}|${unmatchedIds}|${invoiceKey}|${expenses.length}`;
    if (lastAutoKey.current === key) return;
    lastAutoKey.current = key;
    const allCandidates = [...invoices, ...expenses];
    const result = autoReconcile(data.rows, allCandidates);
    if (result.matchedCount > 0) {
      setData(current => ({ ...current, rows: autoReconcile(current.rows, allCandidates).rows }));
      setDirty(true);
      setRedo("");
      setStatus(`Auto-matched ${result.matchedCount} bank line(s) automatically. Review any remaining Unmatched rows below.`);
    }
  }, [data.closed, data.rows, expenses, expensesLoadedMonth, invoices, month, phase]);

  function edit(fn: (current: Month) => Month) {
    setData(fn);
    setDirty(true);
    setStatus("");
    setRedo("");
  }

  function invalidate(current: Month, bank: Bank) {
    return { ...current.accounts, [bank]: { ...current.accounts[bank], verified: false } };
  }

  function patchRow(id: string, patch: Partial<BankRow>) {
    edit(current => ({
      ...current,
      rows: current.rows.map(row => row.id === id ? { ...row, ...patch } : row),
    }));
  }

  function switchMonth(next: string) {
    if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(next) || next === month) return;
    if ((dirty || pendingDoc) && !window.confirm("Switch months and discard unsaved reconciliation edits?")) return;
    revoke();
    setData(initial());
    setFiles({});
    setPreviews({});
    setPendingDoc(undefined);
    setDirty(false);
    setRedo("");
    setSelectedSource("");
    setSelectedRow("");
    setPhase("sources");
    setExpenses([]);
    setExpensesLoadedMonth("");
    version.current = 0;
    lastSave.current = undefined;
    lastAutoKey.current = "";
    setMonth(next);
  }

  function reload() {
    if ((dirty || pendingDoc) && !window.confirm("Reload the Google version and discard unsaved reconciliation edits?")) return;
    void withTask("Reloading Google draft…", async () => {
      const result = await drive<LoadResult>("reconLoad", month);
      revoke();
      version.current = result.version;
      lastSave.current = undefined;
      lastAutoKey.current = "";
      setData(result.data ?? initial());
      setFiles({});
      setPreviews({});
      setPendingDoc(undefined);
      setSelectedRow("");
      setSelectedSource("");
      setDirty(false);
      setRedo("");
      setStatus(result.version ? `Loaded Google revision ${result.version}.` : "Ready for bank statements.");
    });
  }

  async function save(storeClosed = data.closed, action: "save" | "close" | "reopen" = "save") {
    await withTask("Saving to Google Drive…", async () => {
      setRedo(action);
      const snapshot = { ...data, closed: storeClosed, statements: [...data.statements] };
      for (const [index, source] of snapshot.statements.entries()) {
        if (source.evidence) continue;
        const local = files[source.key];
        if (!local) throw Error("Choose the original statement again before saving.");
        setBusy(`Uploading source ${index + 1} of ${snapshot.statements.length}…`);
        const evidence = await uploadEvidence(month, source.key, local.file);
        snapshot.statements[index] = { ...source, evidence };
        setData(current => ({ ...current, statements: current.statements.map(s => s.key === source.key ? { ...s, evidence } : s) }));
      }
      const fingerprint = JSON.stringify(snapshot);
      if (lastSave.current?.fingerprint !== fingerprint) lastSave.current = { fingerprint, key: crypto.randomUUID() };
      setBusy("Saving the reconciliation sheet…");
      const result = await drive<{ version: number }>("reconSave", month, {
        key: lastSave.current.key, version: version.current, data: snapshot,
      });
      version.current = result.version;
      setData(snapshot);
      setDirty(false);
      setRedo("");
      setStatus(`${storeClosed ? "Month closed" : "Draft saved"} in Google · revision ${result.version}.`);
    });
  }

  function removeSource(source: Statement) {
    if (data.rows.some(row => row.source === source.key && row.match)) {
      setError("Clear the confirmed reconciliation matches tied to this source before removing it.");
      return;
    }
    if (data.rows.some(row => row.source === source.key) && !window.confirm("Remove this source and its rows?")) return;
    if (selectedSource === source.key) setSelectedSource("");
    edit(current => {
      const remainingRows = current.rows.filter(row => row.source !== source.key);
      const bankHasRows = remainingRows.some(r => r.bank === source.bank);
      const nextAccounts = invalidate(current, source.bank);
      if (!bankHasRows) {
        nextAccounts[source.bank] = { ...nextAccounts[source.bank], opening: "", closing: "" };
      }
      return {
        ...current,
        statements: current.statements.filter(s => s.key !== source.key),
        rows: remainingRows,
        accounts: nextAccounts,
      };
    });
  }

  function addSources(bank: Bank, incoming: File[], replace?: Statement) {
    if (!incoming.length) return;
    if (replace && data.rows.some(row => row.source === replace.key && row.match)) {
      setError("Clear confirmed reconciliation matches tied to this source before replacing it.");
      return;
    }
    if (replace && data.rows.some(row => row.source === replace.key) &&
        !window.confirm("Replace this source and discard its rows?")) return;
    void withTask("Adding bank sources…", async () => {
      const next: Statement[] = [];
      const local: Record<string, LocalFile> = {};
      const imported: BankRow[] = [];
      const warnings: string[] = [];
      let skippedTotal = 0;
      let outsideOnly = false;
      for (const file of incoming) {
        const extension = file.name.split(".").at(-1)?.toLowerCase();
        const table = extension === "csv" || extension === "xlsx";
        if (!file.size || file.size > 100 * 1024 * 1024 || !table && ![...imageMimes, "application/pdf"].includes(file.type)) {
          warnings.push(`${file.name}: choose an image, PDF, CSV or XLSX up to 100 MB.`);
          continue;
        }
        const key = crypto.randomUUID();
        next.push({ key, bank });
        local[key] = localFile(file);
        attachURL(local[key].url);
        if (table) {
          try {
            const { statementRows } = await import("./import");
            const result = await statementRows(file, bank, key, month);
            imported.push(...result.rows);
            skippedTotal += result.skippedOutsideMonth;
            if (result.outsideMonthOnly) outsideOnly = true;
          } catch (err) {
            warnings.push(`${file.name}: ${messageFor(err)}`);
          }
        }
      }
      if (next.length) {
        setFiles(current => ({ ...current, ...local }));
        edit(current => {
          const kept = current.rows.filter(row => row.source !== replace?.key);
          const merged = [...kept, ...imported];
          const overlapIds = overlaps(merged);
          const importedIds = new Set(imported.map(r => r.id));
          const finalRows = merged.map(row => (importedIds.has(row.id) && overlapIds.has(row.id)) ? { ...row, reviewed: false } : row);
          const nextAccounts = invalidate(current, bank);
          const bal = inferredBalances(finalRows, bank);
          if (bal.opening && (replace || !current.accounts[bank].opening)) {
            nextAccounts[bank] = { ...nextAccounts[bank], opening: bal.opening };
          }
          if (bal.closing && (replace || !current.accounts[bank].closing)) {
            nextAccounts[bank] = { ...nextAccounts[bank], closing: bal.closing };
          }
          return {
            ...current,
            accounts: nextAccounts,
            statements: [...current.statements.filter(s => s.key !== replace?.key), ...next],
            rows: finalRows,
          };
        });
        if (selectedSource === replace?.key) setSelectedSource(next[0].key);
        if (imported.length) {
          const confirmed = imported.filter(r => r.reviewed).length;
          const note = skippedTotal
            ? ` (${skippedTotal} outside ${month} skipped)`
            : outsideOnly
              ? ` (dates are outside ${month} — check Statement month)`
              : "";
          setStatus(
            confirmed === imported.length
              ? `Imported ${imported.length} rows for ${bank}${note} with opening/closing balances filled. Tick full-month coverage and open Reconcile.`
              : `Imported ${imported.length} rows for ${bank}${note} (${confirmed} confirmed). Check remaining rows in Review.`
          );
        }
      }
      if (warnings.length) setError(warnings.join(" "));
    });
  }

  async function original(source: Statement) {
    const local = files[source.key];
    if (local) return local;
    if (!source.evidence) throw Error("Source image is missing. Select it again.");
    const file = new File([await readEvidence(month, source.evidence)], source.evidence.name, { type: source.evidence.mime });
    const url = attachURL(URL.createObjectURL(file));
    setPreviews(current => ({ ...current, [source.key]: url }));
    return { file, url };
  }

  function download(url: string, name: string) {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = name;
    anchor.click();
  }

  function viewKey(key: string) {
    const source = data.statements.find(s => s.key === key);
    if (!source) return;
    void withTask("Opening bank source…", async () => {
      setSelectedSource(key);
      setPhase("review");
      if (!files[key] && !previews[key]) await original(source);
    });
  }

  function scan(source: Statement) {
    if (data.rows.some(row => row.source === source.key)) {
      setError("This source already has rows. Correct them in Review, or remove them before scanning again.");
      return;
    }
    void withTask("Reading screenshot on this device…", async () => {
      const { file } = await original(source);
      const { scanStatement } = await import("./import");
      const found = await scanStatement(file, source.bank, source.key, month);
      setSelectedSource(source.key);
      setPhase("review");
      if (!found.rows.length) {
        setStatus("No rows were readable. Keep the screenshot open and add bank rows manually.");
        return;
      }
      edit(current => {
        const finalRows = [...current.rows, ...found.rows];
        const nextAccounts = { ...current.accounts };
        const bal = inferredBalances(finalRows, source.bank);
        if (bal.opening && !current.accounts[source.bank].opening) {
          nextAccounts[source.bank] = { ...nextAccounts[source.bank], opening: bal.opening };
        }
        if (bal.closing && !current.accounts[source.bank].closing) {
          nextAccounts[source.bank] = { ...nextAccounts[source.bank], closing: bal.closing };
        }
        return { ...current, rows: finalRows, accounts: nextAccounts };
      });
      const note = found.skippedOutsideMonth
        ? ` (${found.skippedOutsideMonth} outside ${month} skipped)`
        : found.outsideMonthOnly
          ? ` (dates are outside ${month} — check Statement month)`
          : "";
      setStatus(`${found.rows.length} OCR proposals${note}. Compare each one with the image before confirming.`);
    });
  }

  function addManual(bank: Bank) {
    const options = data.statements.filter(s => s.bank === bank);
    const source = options.find(s => s.key === selectedSource)?.key ?? options[0]?.key;
    edit(current => ({ ...current, rows: [...current.rows, blankRow(bank, source)] }));
  }

  function approve(row: BankRow) {
    if (rowProblem(row, month) || (overlaps(data.rows).has(row.id) && !row.overlapReviewed)) return;
    edit(current => ({
      ...current, rows: current.rows.map(r => r.id === row.id ? { ...r, reviewed: true } : r),
      accounts: invalidate(current, row.bank),
    }));
  }

  function approveAll() {
    const overlapIds = overlaps(data.rows);
    edit(current => {
      const changedBanks = new Set<Bank>();
      const rows = current.rows.map(row => {
        if (row.reviewed || rowProblem(row, month) || (overlapIds.has(row.id) && !row.overlapReviewed)) return row;
        changedBanks.add(row.bank);
        return { ...row, reviewed: true };
      });
      if (!changedBanks.size) return current;
      let accounts = current.accounts;
      for (const bank of changedBanks) accounts = { ...accounts, [bank]: { ...accounts[bank], verified: false } };
      return { ...current, rows, accounts };
    });
  }

  function revokeRow(row: BankRow, remove: boolean) {
    if ((row.match || row.draftMatch) && !window.confirm("Changing this bank row clears its confirmed match. Continue?")) return;
    const peer = row.match?.peer;
    edit(current => ({
      ...current, accounts: invalidate(current, row.bank),
      rows: current.rows.filter(r => !remove || r.id !== row.id).map(r => {
        if (r.id === peer) return { ...r, match: undefined };
        if (r.id !== row.id) return r;
        return { ...r, reviewed: false, match: undefined, draftMatch: r.match?.peer ? undefined : r.match ?? r.draftMatch, overlapReviewed: false };
      }),
    }));
  }

  function moveRow(row: BankRow, delta: number) {
    const index = data.rows.indexOf(row);
    let target = index + delta;
    while (data.rows[target] && data.rows[target].bank !== row.bank) target += delta;
    if (!data.rows[target]) return;
    edit(current => {
      const rows = [...current.rows];
      [rows[index], rows[target]] = [rows[target], rows[index]];
      return { ...current, rows, accounts: invalidate(current, row.bank) };
    });
  }

  function pair(row: BankRow, peerId: string) {
    const peer = transferPeers(row, data.rows).find(candidate => candidate.id === peerId);
    if (!peer) return;
    edit(current => ({
      ...current, rows: current.rows.map(r => {
        if (r.id !== row.id && r.id !== peer.id) return r;
        const prior = r.draftMatch ?? blankMatch();
        return { ...r, match: { ...prior, category: "Transfer", allocations: [], peer: r.id === row.id ? peer.id : row.id }, draftMatch: undefined };
      }),
    }));
  }

  function editMatch(row: BankRow) {
    const match = row.match;
    const peer = match?.peer;
    edit(current => ({
      ...current, rows: current.rows.map(r => r.id === row.id || r.id === peer ?
        { ...r, match: undefined, draftMatch: r.match ? { ...r.match, peer: undefined } : undefined } : r),
    }));
  }

  function addDocument(row: BankRow, file: Evidence, role: string) {
    const match = row.draftMatch ?? blankMatch();
    if (match.documents.some(doc => doc.file.id === file.id && doc.role === role)) return;
    patchRow(row.id, { draftMatch: { ...match, documents: [...match.documents, { file, role }] } });
  }

  function uploadDocument(input: PendingDocument) {
    if (pendingDoc && pendingDoc.key !== input.key) {
      setError("Retry or discard the pending evidence upload first.");
      return;
    }
    void withTask("Uploading supporting evidence…", async () => {
      setPendingDoc(input);
      const row = data.rows.find(r => r.id === input.rowId);
      if (!row || row.match || !row.reviewed) throw Error("Reopen this bank line before retrying its evidence.");
      const file = await uploadEvidence(month, input.key, input.file);
      addDocument(row, file, input.role);
      setPendingDoc(undefined);
      setStatus("Evidence copied to Drive. Save the month to keep the link.");
    });
  }

  function linkEvidence(row: BankRow, reference: string, role: string) {
    void withTask("Copying Drive document…", async () => {
      const id = driveId(reference);
      if (!id) throw Error("Enter a Google Drive document link or file ID.");
      const result = await drive<{ file: Evidence }>("reconLink", month, { id });
      addDocument(row, result.file, role);
      setStatus("Evidence copied to Drive. Save the month to keep the link.");
    });
  }

  function previewEvidence(file: Evidence) {
    void withTask("Retrieving evidence…", async () => {
      const url = attachURL(URL.createObjectURL(new Blob([await readEvidence(month, file)], { type: file.mime })));
      download(url, file.name);
    });
  }

  function exportMonth() {
    void withTask("Building the accountant pack…", async () => {
      const { accountantPack } = await import("./export");
      const pack = await accountantPack(month, data, file => readEvidence(month, file));
      const url = attachURL(URL.createObjectURL(new Blob([new Uint8Array(pack.zip)], { type: "application/zip" })));
      download(url, `Subata-Reconciliation-${month}.zip`);
      setStatus(pack.missing ? `Pack downloaded. ${pack.missing} missing evidence link(s) listed in Excel.` : "Accountant pack downloaded.");
    });
  }

  const selected = data.rows.find(r => r.id === selectedRow && r.reviewed);
  const activeSource = data.statements.find(s => s.key === selectedSource);
  const sourceURL = activeSource ? files[activeSource.key]?.url ?? previews[activeSource.key] : undefined;
  const sourceName = (key: string) => files[key]?.file.name ?? data.statements.find(s => s.key === key)?.evidence?.name ?? "Source";
  const sourceMime = activeSource ? files[activeSource.key]?.file.type || activeSource.evidence?.mime : undefined;
  const blockers = closeProblems(data);

  return <section className={styles.workspace} aria-labelledby="bank-reconciliation-heading">
    <fieldset className={styles.fieldset} disabled={!!busy}>
      <div className={styles.header}>
        <div><h2 id="bank-reconciliation-heading">Bank Reconciliation</h2>
          <p>Start with both bank accounts. Review the entries, match the money and export one pack.</p></div>
        <label>Statement month<input type="month" value={month} onChange={e => switchMonth(e.target.value)} /></label>
      </div>
      <div className={styles.toolbar}>
        <div className={styles.actions}>
          {(["sources", "review", "match"] as const).map((tab, index) => <button type="button" key={tab}
            aria-pressed={phase === tab} onClick={() => setPhase(tab)}>{["Bank sources", "Review", "Reconcile"][index]}</button>)}
        </div>
        <div className={styles.actions}>
          <span className={styles.caption}>{data.closed ? "Closed" : dirty ? "Unsaved edits" : version.current ? "Saved in Google" : "Draft"}</span>
          <button type="button" onClick={reload}>Reload from Google</button>
          {!data.closed && <button type="button" className={styles.primary} disabled={!!pendingDoc} onClick={() => void save()}>Save draft to Google</button>}
        </div>
      </div>
      {!!busy && <p role="status">{busy}</p>}
      {status && <p role="status">{status}</p>}
      {error && <div role="alert" className={styles.error}>{error}
        {redo && <button type="button" onClick={() => void save(redo === "close" || redo === "save" && data.closed, redo)}>Retry Google save</button>}
      </div>}
      {pendingDoc && <div className={styles.error} role="status">Evidence upload pending · {pendingDoc.file.name}
        <button type="button" onClick={() => uploadDocument(pendingDoc)}>Retry evidence upload</button>
        <button type="button" onClick={() => setPendingDoc(undefined)}>Discard pending upload</button>
      </div>}
      {phase === "sources" && <BankSources data={data} files={files} previews={previews}
        add={addSources} remove={removeSource} preview={s => viewKey(s.key)} scan={scan} view={viewKey}
        setAccount={(bank, change) => edit(current => ({ ...current, accounts: { ...current.accounts, [bank]: { ...current.accounts[bank], ...change } } }))} />}
      {phase === "review" && <StatementReview month={month} data={data} add={addManual} patch={patchRow} approve={approve}
        approveAll={approveAll} remove={row => revokeRow(row, true)} revise={row => revokeRow(row, false)} move={moveRow}
        selectSource={viewKey} sourceName={sourceName} selectedSource={selectedSource}
        original={activeSource && <div className={styles.original}>
          <div className={styles.heading}><strong>{sourceName(activeSource.key)}</strong>
            <button type="button" onClick={() => setSelectedSource("")}>Hide original</button></div>
          {sourceURL && (imageMimes.includes(sourceMime) ? <img src={sourceURL} alt={sourceName(activeSource.key)} /> :
            <button type="button" onClick={() => download(sourceURL, sourceName(activeSource.key))}>Download original source</button>)}
        </div>} />}
      {phase === "match" && <>
        {invoiceNotice && <p className={styles.warning}>{invoiceNotice}</p>}
        {expenseNotice && <p className={styles.caption}>{expenseNotice}</p>}
        <ReconciliationList
          data={data}
          active={selectedRow}
          select={setSelectedRow}
          onAutoMatch={() => runAutoMatch(false)}
          invoices={invoices}
          onRefreshInvoices={onRefreshInvoices}
          refreshingInvoices={refreshingInvoices}
        >
          {selected && <MatchEditor key={selected.id} data={data} row={selected} candidates={[...invoices, ...expenses]}
            update={match => patchRow(selected.id, { draftMatch: match })}
            confirm={match => patchRow(selected.id, { match, draftMatch: undefined })}
            pair={id => pair(selected, id)} clear={() => editMatch(selected)}
            attach={(file, role) => uploadDocument({ file, role, key: crypto.randomUUID(), rowId: selected.id })}
            link={(url, role) => linkEvidence(selected, url, role)} preview={previewEvidence} />}
        </ReconciliationList>
      </>}
      <section className={styles.panel}>
        <div className={styles.heading}><div><h3>Accountant pack</h3>
          <p>One ZIP with both banks, source statements, supporting evidence and open items.</p></div>
          <div className={styles.actions}>
            <button type="button" disabled={dirty || !version.current || !!pendingDoc} onClick={exportMonth}>Download accountant pack</button>
            {data.closed ? <button type="button" disabled={!!pendingDoc} onClick={() => void save(false, "reopen")}>Reopen month</button> :
              <button type="button" className={styles.primary} disabled={!!blockers.length || !!pendingDoc}
                onClick={() => {
                  const count = openItems(data).length;
                  if (!count || window.confirm(`Close this month with ${count} open items listed for the accountant?`)) void save(true, "close");
                }}>Close month</button>}
          </div>
        </div>
        {dirty && <p className={styles.caption}>Save the draft before exporting the pack.</p>}
        {!data.closed && blockers.length > 0 && <ul className={styles.checklist}>{blockers.map((issue, i) => <li key={i}>{issue}</li>)}</ul>}
      </section>
    </fieldset>
  </section>;
}
