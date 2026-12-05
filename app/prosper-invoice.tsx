"use client";

import {
  useEffect,
  useRef,
  useState,
  useTransition,
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type ReactNode,
} from "react";
import { approveInvoice, checkProsperDuplicate, updateApprovedInvoice } from "./history-actions";
import { compactStamp, DirectorStamp } from "./stamp";
import Image from "next/image";
import { formatAmount, parseAmount, vatRate } from "./amounts";
import { InvoiceAmountInWords, InvoicePaymentDetails } from "./invoice-details";
import {
  calculateProsperInvoice,
  prosperInvoiceNumber,
  prosperPeriod,
  prosperShare,
  type ProsperAmountBasis,
} from "./prosper-amounts";
import { formatInvoiceDate } from "./invoice-format";
import { backupInvoiceToSalesMaster } from "./sheets-sync";
import { saveInvoicePdfToDrive, uploadProsperSlip } from "./expense-sync";
import { saveToInvoiceHistory, updateLocalInvoiceRecord } from "./invoice-history-panel";
import { prepareSlipForDrive, scanProsperSlip, type PreparedSlip } from "./scan-prosper-slip";
import { buildInvoicePdfHtml } from "./invoice-pdf-html";
import type { ProsperCopy } from "./history-types";
import styles from "./preview.module.css";

const agreement = "Property Management Agreement dated 01-Jan-2026";
const email = "enquiry@subatavillas.com";
const vatLabel = "ภาษีมูลค่าเพิ่ม / VAT " + vatRate + "%";

export function ProsperInvoice({
  developerField,
  invoiceDate,
  draftId,
  bankAccount,
  canSync,
  initialCopy,
  initialMessage,
  autoPrint,
  onAutoPrintConsumed,
  onGoToCollections,
  onNewInvoice,
  onSaved,
}: {
  developerField?: ReactNode;
  invoiceDate: string;
  draftId: string;
  bankAccount: string;
  canSync: boolean;
  initialCopy?: ProsperCopy;
  initialMessage?: string;
  autoPrint?: boolean;
  onAutoPrintConsumed?: () => void;
  onGoToCollections?: (invoiceNo: string) => void;
  onNewInvoice?: () => void;
  onSaved?: () => void;
}) {
  const [date, setDate] = useState(initialCopy?.date ?? invoiceDate);
  const [period, setPeriod] = useState(
    () => initialCopy?.period ?? prosperPeriod(initialCopy?.receivedOn || initialCopy?.date || invoiceDate)
  );
  const [amountText, setAmountText] = useState(initialCopy?.amountText ?? "");
  const [basis, setBasis] = useState<ProsperAmountBasis>(initialCopy?.basis ?? "owner-inclusive");
  const [receivedOn, setReceivedOn] = useState(initialCopy?.receivedOn || "");
  const [bankReference, setBankReference] = useState(initialCopy?.bankReference || "");
  const [evidenceUrl, setEvidenceUrl] = useState(initialCopy?.evidenceUrl || "");
  const [pdfUrl, setPdfUrl] = useState(initialCopy?.pdfUrl || "");
  const [stamp, setStamp] = useState(initialCopy?.stamp);
  const [confirmed, setConfirmed] = useState(false);
  const [editing, setEditing] = useState(false);
  const editSnapshot = useRef<ProsperCopy | null>(null);
  const articleRef = useRef<HTMLElement>(null);

  // Payment slip image lives strictly in temporary page memory until uploaded to Google Drive.
  const [slip, setSlip] = useState<PreparedSlip | null>(null);
  const [scanning, setScanning] = useState(false);
  const [scanStatus, setScanStatus] = useState("");
  const [scanError, setScanError] = useState("");
  const [dragActive, setDragActive] = useState(false);
  const activeScan = useRef<AbortController | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const manualEdits = useRef<{ date?: boolean; period?: boolean }>({});
  const submittingRef = useRef(false);
  const autoPrintedRef = useRef(false);

  const [syncing, startSync] = useTransition();
  const [saved, setSaved] = useState<{ invoiceNo?: string; message?: string; error?: string }>({
    invoiceNo: initialCopy?.invoiceNo,
    message: initialMessage || undefined,
  });
  const [historyStatus, setHistoryStatus] = useState("");
  const [draftPrint, setDraftPrint] = useState(false);

  useEffect(() => {
    if (initialCopy?.invoiceNo) {
      setSaved((current) =>
        current.invoiceNo === initialCopy.invoiceNo ? current : { ...current, invoiceNo: initialCopy.invoiceNo }
      );
    }
  }, [initialCopy?.invoiceNo]);

  useEffect(() => {
    const done = () => setDraftPrint(false);
    window.addEventListener("afterprint", done);
    return () => window.removeEventListener("afterprint", done);
  }, []);

  useEffect(() => {
    if (!autoPrint || autoPrintedRef.current) return;
    autoPrintedRef.current = true;
    onAutoPrintConsumed?.();
    if (initialCopy?.invoiceNo) {
      requestAnimationFrame(() => requestAnimationFrame(() => window.print()));
    } else {
      setDraftPrint(true);
      requestAnimationFrame(() => requestAnimationFrame(() => window.print()));
    }
  }, [autoPrint, initialCopy?.invoiceNo, onAutoPrintConsumed]);

  useEffect(() => {
    return () => {
      activeScan.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!slip?.previewUrl) return;
    const url = slip.previewUrl;
    return () => URL.revokeObjectURL(url);
  }, [slip?.previewUrl]);

  const invoiceNo = saved.invoiceNo;
  const locked = Boolean(invoiceNo) && !editing;
  const amount = parseAmount(amountText);
  const invoice = calculateProsperInvoice(amount, basis);
  const validPeriod = Boolean(period.start && period.end && period.start <= period.end);
  const expectedNo = validPeriod ? prosperInvoiceNumber(period.start) : "";
  const description = "Owner’s " + prosperShare + "% Revenue Share under Property Management Agreement";
  const periodText = validPeriod
    ? formatInvoiceDate(period.start) + " to " + formatInvoiceDate(period.end)
    : "";
  const canPrint = Boolean(date && validPeriod && invoice.gross > BigInt(0));

  function prosperCopy(overrides?: Partial<ProsperCopy>): ProsperCopy {
    return {
      id: draftId,
      invoiceNo,
      pdfUrl: pdfUrl || undefined,
      series: "prosper",
      date,
      period,
      amountText,
      basis,
      receivedOn,
      bankReference: bankReference.trim() || undefined,
      evidenceUrl: evidenceUrl || undefined,
      stamp: stamp?.image ? stamp : undefined,
      ...overrides,
    };
  }

  function startEditing() {
    editSnapshot.current = prosperCopy();
    setEditing(true);
    setSaved((current) => ({ invoiceNo: current.invoiceNo }));
  }

  function cancelEditing() {
    const snap = editSnapshot.current;
    if (snap) {
      setDate(snap.date);
      setPeriod(snap.period);
      setAmountText(snap.amountText);
      setBasis(snap.basis);
      setReceivedOn(snap.receivedOn || "");
      setBankReference(snap.bankReference || "");
      setEvidenceUrl(snap.evidenceUrl || "");
      setPdfUrl(snap.pdfUrl || "");
      setStamp(snap.stamp);
    }
    setEditing(false);
    setSaved((current) => ({ invoiceNo: current.invoiceNo, message: "Edit cancelled — original saved invoice restored." }));
  }

  function clearSlip() {
    activeScan.current?.abort();
    activeScan.current = null;
    setScanning(false);
    setSlip(null);
    setScanStatus("");
    setScanError("");
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  async function processSlipFile(file: File) {
    if (invoiceNo) return;
    activeScan.current?.abort();
    const controller = new AbortController();
    activeScan.current = controller;
    setScanError("");
    setScanStatus("Preparing screenshot and scanning with local OCR…");
    setScanning(true);

    try {
      const prepared = await prepareSlipForDrive(file);
      if (controller.signal.aborted) {
        URL.revokeObjectURL(prepared.previewUrl);
        return;
      }
      setSlip(prepared);
      setEvidenceUrl("");

      const extracted = await scanProsperSlip(file, controller.signal);
      if (controller.signal.aborted) return;

      const found: string[] = [];
      const missing: string[] = [];

      if (extracted.amount) {
        setAmountText(extracted.amount);
        setBasis("owner-inclusive");
        const parsedAmt = parseAmount(extracted.amount);
        found.push("฿" + (parsedAmt !== null ? formatAmount(parsedAmt) : extracted.amount));
      } else {
        missing.push("amount");
      }

      if (extracted.date) {
        setReceivedOn(extracted.date);
        setDate(extracted.date);
        const inferred = prosperPeriod(extracted.date);
        if (inferred.start && inferred.end) {
          setPeriod(inferred);
          found.push(formatInvoiceDate(extracted.date));
          found.push("Period " + formatInvoiceDate(inferred.start) + " – " + formatInvoiceDate(inferred.end));
          const predicted = prosperInvoiceNumber(inferred.start);
          if (predicted) found.push(predicted);
        } else {
          found.push(formatInvoiceDate(extracted.date));
        }
        manualEdits.current = {};
      } else {
        missing.push("transfer date");
      }

      if (extracted.bankReference) {
        setBankReference(extracted.bankReference);
        found.push("Ref " + extracted.bankReference);
      }

      if (found.length) {
        const prefix = extracted.senderMatched ? "Read from Prosper payment advice: " : "Extracted from screenshot: ";
        const suffix = missing.length
          ? ` Please enter the ${missing.join(" and ")} manually, then review before approving.`
          : " Please verify the fields below before approving.";
        setScanStatus(prefix + found.join(" · ") + "." + suffix);
      } else {
        setScanStatus(
          "Screenshot attached for Google Drive, but OCR could not read the amount or date clearly. Enter the fields below manually."
        );
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setScanError(error instanceof Error ? error.message : "Could not scan this screenshot.");
      setScanStatus("");
    } finally {
      if (activeScan.current === controller) {
        setScanning(false);
      }
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file) void processSlipFile(file);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragActive(false);
    if (invoiceNo || syncing) return;
    const file = event.dataTransfer.files?.[0];
    if (file) void processSlipFile(file);
  }

  function handlePaste(event: ClipboardEvent<HTMLElement>) {
    if (invoiceNo || syncing) return;
    const item = Array.from(event.clipboardData.items).find((entry) => entry.type.startsWith("image/"));
    const file = item?.getAsFile();
    if (file) {
      event.preventDefault();
      void processSlipFile(file);
    }
  }

  function handleReceivedDateChange(nextDate: string) {
    setReceivedOn(nextDate);
    if (!nextDate) return;
    if (!manualEdits.current.date) setDate(nextDate);
    if (!manualEdits.current.period) {
      const inferred = prosperPeriod(nextDate);
      if (inferred.start && inferred.end) setPeriod(inferred);
    }
  }

  function printCurrent() {
    setDraftPrint(true);
    requestAnimationFrame(() => requestAnimationFrame(() => window.print()));
  }

  function storeDraft(print = false) {
    startSync(async () => {
      try {
        const packedStamp = await compactStamp(stamp);
        if (packedStamp !== stamp) setStamp(packedStamp);
        const msg = await saveToInvoiceHistory(prosperCopy({ stamp: packedStamp }));
        setHistoryStatus(`${msg} Click "Start a new invoice" before entering a different Prosper invoice.`);
        onSaved?.();
        if (print) printCurrent();
      } catch (error) {
        setHistoryStatus(error instanceof Error ? error.message : "Could not save this invoice.");
      }
    });
  }

  function saveInvoice() {
    if (submittingRef.current || invoiceNo) return;
    submittingRef.current = true;
    startSync(async () => {
      try {
        setSaved((current) => ({ invoiceNo: current.invoiceNo }));

        // 1. Check whether this Prosper period / invoice number is already approved before uploading anything to Drive.
        const existing = await checkProsperDuplicate(period.start, period.end, expectedNo || undefined);
        if (existing.exists) {
          if (existing.evidenceUrl) setEvidenceUrl(existing.evidenceUrl);
          setSaved({
            error:
              `Already saved: ${existing.invoiceNo} is already approved for this period. Open it from Saved Invoices · Property Management instead of saving again.`,
          });
          return;
        }

        // 2. Upload attached screenshot directly to Google Drive (never stored in browser or Vercel).
        let driveUrl = evidenceUrl;
        let reusedDriveSlip = false;
        if (slip && !driveUrl) {
          const uploaded = await uploadProsperSlip({
            invoiceNo: expectedNo || undefined,
            date: receivedOn || date,
            periodStart: period.start,
            periodEnd: period.end,
            bankReference: bankReference.trim() || undefined,
            fileBase64: slip.base64,
            fileName: slip.name,
            fileMime: slip.mime,
          });
          if (uploaded.duplicate && uploaded.evidenceUrl) {
            // Step 1 already verified this invoice number/period is not yet approved in Invoice Books,
            // so reuse the existing Drive payment slip instead of blocking invoice approval.
            driveUrl = uploaded.evidenceUrl;
            reusedDriveSlip = true;
            setEvidenceUrl(driveUrl);
            setSlip(null);
          } else if (uploaded.error || !uploaded.evidenceUrl) {
            setSaved({
              error:
                (uploaded.error || "Could not upload payment screenshot to Google Drive.") +
                " Your invoice was not approved yet — please retry.",
            });
            return;
          } else {
            driveUrl = uploaded.evidenceUrl;
            setEvidenceUrl(driveUrl);
          }
        }

        // 3. Issue and lock the invoice in Invoice Books.
        const packedStamp = await compactStamp(stamp);
        if (packedStamp !== stamp) setStamp(packedStamp);
        const copy = prosperCopy({ evidenceUrl: driveUrl || undefined, stamp: packedStamp });
        const result = await approveInvoice(copy, confirmed);
        if (result.error || !result.invoiceNo) {
          setSaved({ invoiceNo: result.invoiceNo, error: result.error || "Could not approve this invoice." });
          return;
        }
        updateLocalInvoiceRecord(result.record);
        onSaved?.();

        // Lock the final invoice number in UI immediately so "Draft" disappears right away (even while PDF & backup run).
        if (slip) setSlip(null);
        const slipNote = driveUrl
          ? reusedDriveSlip
            ? " Linked existing payment slip in Google Drive."
            : " Payment slip saved to Google Drive."
          : "";
        setSaved({
          invoiceNo: result.invoiceNo,
          message: `Tax invoice / receipt approved (${result.invoiceNo}).${slipNote} Saving PDF to Google Drive & backing up…`,
        });

        // 4. Save printable PDF directly to Google Drive (Subata Settle / Saved Invoices).
        let savedPdfUrl = pdfUrl;
        let pdfNote = "";
        try {
          const html = await buildInvoicePdfHtml(articleRef.current, result.invoiceNo);
          if (html) {
            const pdfRes = await saveInvoicePdfToDrive({
              invoiceNo: result.invoiceNo,
              label: "Prosper",
              html,
            });
            if (pdfRes.pdfUrl) {
              savedPdfUrl = pdfRes.pdfUrl;
              setPdfUrl(savedPdfUrl);
              pdfNote = "Invoice PDF saved to Google Drive (Saved Invoices).";
              const withPdf = await updateApprovedInvoice({
                ...copy,
                invoiceNo: result.invoiceNo,
                pdfUrl: savedPdfUrl,
              });
              updateLocalInvoiceRecord(withPdf.record);
              onSaved?.();
            } else if (pdfRes.error) {
              pdfNote = "(Drive PDF: " + pdfRes.error + ")";
            }
          }
        } catch {
          pdfNote = "(Drive PDF export unavailable; you can still Print / Save as PDF.)";
        }

        // 5. Mirror to Sales Master without risking the already-approved UI state.
        let backupNote = "";
        try {
          const backup = await backupInvoiceToSalesMaster({
            requestId: copy.id,
            invoiceNo: result.invoiceNo,
            series: "prosper",
            date,
            customer: "Prosper Hospitality Co., Ltd.",
            developer: "Prosper",
            buyer: "",
            project: "Property Management Revenue Share",
            unit: "",
            base: Number(invoice.subtotal) / 100,
            vat: Number(invoice.vat) / 100,
            gross: Number(invoice.gross) / 100,
            wht: 0,
            net: Number(invoice.gross) / 100,
            periodStart: period.start,
            periodEnd: period.end,
            bankReference: bankReference.trim() || undefined,
            evidenceUrl: driveUrl || undefined,
            snapshot: JSON.stringify({ ...copy, invoiceNo: result.invoiceNo, pdfUrl: savedPdfUrl || undefined, confirmed: true }),
          });
          if (backup.backedUp || backup.invoiceNo) backupNote = "Backed up to Sales Master.";
          else if (backup.error) backupNote = "(Sales Master backup: " + backup.error + ")";
        } catch {
          backupNote = "(Sales Master backup unavailable; invoice is still approved.)";
        }

        const notes: string[] = ["Tax invoice / receipt approved (" + result.invoiceNo + ")."];
        if (driveUrl) notes.push(reusedDriveSlip ? "Linked existing payment slip in Google Drive." : "Payment slip saved to Google Drive.");
        if (pdfNote) notes.push(pdfNote);
        if (backupNote) notes.push(backupNote);
        setSaved({ invoiceNo: result.invoiceNo, message: notes.join(" ") });
      } finally {
        submittingRef.current = false;
      }
    });
  }

  function saveEditedInvoice() {
    if (submittingRef.current || !invoiceNo) return;
    submittingRef.current = true;
    startSync(async () => {
      try {
        setSaved({ invoiceNo, message: `Saving changes and overwriting ${invoiceNo}…` });

        // 1. Overwrite the single PDF copy in Google Drive (Subata Settle / Saved Invoices).
        let nextPdfUrl = pdfUrl;
        let pdfNote = "";
        try {
          const html = await buildInvoicePdfHtml(articleRef.current, invoiceNo);
          if (html) {
            const pdfRes = await saveInvoicePdfToDrive({
              invoiceNo,
              label: "Prosper",
              html,
            });
            if (pdfRes.pdfUrl) {
              nextPdfUrl = pdfRes.pdfUrl;
              setPdfUrl(nextPdfUrl);
              pdfNote = pdfRes.overwritten
                ? "Google Drive PDF overwritten (single latest copy)."
                : "Invoice PDF saved to Google Drive (Saved Invoices).";
            } else if (pdfRes.error) {
              pdfNote = "(Drive PDF: " + pdfRes.error + ")";
            }
          }
        } catch {
          pdfNote = "(Drive PDF update unavailable.)";
        }

        // 2. Overwrite the single record in Invoice Books (same id & invoiceNo — zero duplicates).
        const packedStamp = await compactStamp(stamp);
        if (packedStamp !== stamp) setStamp(packedStamp);
        const updatedCopy = prosperCopy({ invoiceNo, pdfUrl: nextPdfUrl || undefined, stamp: packedStamp });
        const result = await updateApprovedInvoice(updatedCopy);
        if (result.error || !result.invoiceNo) {
          setSaved({ invoiceNo, error: result.error || "Could not overwrite this saved invoice." });
          return;
        }
        updateLocalInvoiceRecord(result.record);
        onSaved?.();

        // 3. Overwrite the single row in Sales Master Invoice Register.
        let backupNote = "";
        try {
          const backup = await backupInvoiceToSalesMaster({
            requestId: updatedCopy.id,
            invoiceNo,
            series: "prosper",
            date,
            customer: "Prosper Hospitality Co., Ltd.",
            developer: "Prosper",
            buyer: "",
            project: "Property Management Revenue Share",
            unit: "",
            base: Number(invoice.subtotal) / 100,
            vat: Number(invoice.vat) / 100,
            gross: Number(invoice.gross) / 100,
            wht: 0,
            net: Number(invoice.gross) / 100,
            periodStart: period.start,
            periodEnd: period.end,
            bankReference: bankReference.trim() || undefined,
            evidenceUrl: evidenceUrl || undefined,
            overwrite: true,
            snapshot: JSON.stringify({ ...updatedCopy, confirmed: true }),
          });
          if (backup.backedUp || backup.invoiceNo) backupNote = "Sales Master row updated in place.";
          else if (backup.error) backupNote = "(Sales Master: " + backup.error + ")";
        } catch {
          backupNote = "(Sales Master update unavailable.)";
        }

        setEditing(false);
        const notes = [`Saved changes to ${invoiceNo} (previous version overwritten).`];
        if (pdfNote) notes.push(pdfNote);
        if (backupNote) notes.push(backupNote);
        setSaved({ invoiceNo, message: notes.join(" ") });
      } finally {
        submittingRef.current = false;
      }
    });
  }

  return (
    <div className={`${styles.workspace} ${styles.prosperWorkspace}`} onPaste={handlePaste}>
      <section className={styles.editor}>
        <h1>Property Management · Prosper</h1>
        <p>Attach the SCB bank transfer screenshot to auto-fill Prosper’s twice-monthly VAT-inclusive Tax Invoice / Receipt.</p>

        {!invoiceNo && (
          <div
            className={`${styles.slipDropzone} ${dragActive ? styles.slipDropzoneActive : ""}`}
            onDragOver={(event) => {
              event.preventDefault();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={handleDrop}
          >
            <div className={styles.slipDropHeader}>
              <div>
                <strong>Bank transfer screenshot (SCB Payment Advice)</strong>
                <p className={styles.privacyNote}>
                  Scanned locally with free OCR. Uploaded only to your Google Drive (<code>Subata Settle / Prosper Payment Slips</code>) on approval — never stored in browser or Vercel.
                </p>
              </div>
              <div className={styles.actions}>
                <button
                  type="button"
                  disabled={syncing || scanning}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {slip ? "Replace screenshot" : "Upload screenshot"}
                </button>
                {slip && (
                  <button type="button" disabled={syncing} onClick={clearSlip}>
                    Remove
                  </button>
                )}
              </div>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              hidden
              onChange={handleFileChange}
            />
            {!slip && (
              <p className={styles.privacyNote}>
                Drop an image here, click <strong>Upload screenshot</strong>, or press <strong>Ctrl+V / Cmd+V</strong> to paste a screenshot.
              </p>
            )}
            {scanning && <p role="status">Scanning payment advice with local OCR…</p>}
            {scanStatus && !scanning && <p role="status" className={styles.slipScanOk}>{scanStatus}</p>}
            {scanError && <p role="alert">{scanError}</p>}
            {slip && (
              <img
                src={slip.previewUrl}
                alt="Attached Prosper bank transfer advice preview"
                className={styles.slipPreview}
              />
            )}
          </div>
        )}

        {pdfUrl && (
          <p className={styles.slipDriveLink}>
            Saved invoice PDF (Google Drive → <code>Subata Settle / Saved Invoices</code>):{" "}
            <a href={pdfUrl} target="_blank" rel="noreferrer">
              Open latest invoice PDF ↗
            </a>
          </p>
        )}

        {evidenceUrl && (
          <p className={styles.slipDriveLink}>
            Google Drive payment slip:{" "}
            <a href={evidenceUrl} target="_blank" rel="noreferrer">
              Open saved screenshot in Google Drive ↗
            </a>
          </p>
        )}

        <fieldset disabled={locked || syncing} className={styles.fields}>
          {developerField}
          <label>
            Bank receipt date
            <input
              type="date"
              max={invoiceDate}
              value={receivedOn}
              onChange={(event) => handleReceivedDateChange(event.target.value)}
            />
          </label>
          <label>
            Invoice date
            <input
              type="date"
              value={date}
              onChange={(event) => {
                manualEdits.current.date = true;
                setDate(event.target.value);
              }}
            />
          </label>
          <label>
            Invoice Number
            <input
              readOnly
              value={invoiceNo ?? (expectedNo ? `${expectedNo} (assigned on approval)` : "Assigned when issued")}
            />
          </label>
          <label>
            Period start
            <input
              type="date"
              value={period.start}
              onChange={(event) => {
                manualEdits.current.period = true;
                const start = event.target.value;
                setPeriod((current) => ({ ...current, start }));
              }}
            />
          </label>
          <label>
            Period end
            <input
              type="date"
              min={period.start}
              value={period.end}
              onChange={(event) => {
                manualEdits.current.period = true;
                const end = event.target.value;
                setPeriod((current) => ({ ...current, end }));
              }}
            />
          </label>
          <label>
            Amount received (THB)
            <input
              inputMode="decimal"
              value={amountText}
              placeholder="e.g. 71578.90"
              aria-invalid={Boolean(amountText && amount === null)}
              onChange={(event) => setAmountText(event.target.value)}
            />
          </label>
          <label>
            Amount basis
            <select value={basis} onChange={(event) => setBasis(event.target.value as ProsperAmountBasis)}>
              <option value="owner-inclusive">Owner’s 78% share, including VAT (bank amount)</option>
              <option value="owner-exclusive">Owner’s 78% share, before VAT</option>
              <option value="revenue-before-split">Gross revenue before split, VAT included in owner’s share</option>
            </select>
          </label>
          <label>
            Bank batch reference (optional)
            <input
              value={bankReference}
              maxLength={100}
              placeholder="e.g. 261130190959"
              onChange={(event) => setBankReference(event.target.value)}
            />
          </label>
        </fieldset>
        {!validPeriod && <p role="alert">Enter a valid period start and end date.</p>}
        {amountText && amount === null && <p role="alert">Enter a THB amount with up to two decimal places.</p>}
        {receivedOn && receivedOn > invoiceDate && (
          <p role="alert">Bank receipt date cannot be later than today.</p>
        )}

        <div className={styles.fields}>
          <div id="prosper-stamp-editor" />
        </div>
        <div className={styles.actions}>
          {!invoiceNo && (
            <button type="button" disabled={syncing || scanning} onClick={() => storeDraft()}>
              Save Draft
            </button>
          )}
          <button
            type="button"
            className={invoiceNo && !editing ? styles.primaryBtn : undefined}
            disabled={!canPrint || syncing}
            onClick={invoiceNo ? () => window.print() : printCurrent}
          >
            {invoiceNo ? "Print final invoice / Save as PDF" : "Print draft / Save PDF"}
          </button>
          {!invoiceNo && onNewInvoice && (Boolean(amountText || receivedOn || slip || historyStatus || initialCopy)) && (
            <button type="button" disabled={syncing || scanning} onClick={onNewInvoice}>
              Start a new invoice
            </button>
          )}
        </div>
        {canSync && !invoiceNo && (() => {
          const missing: string[] = [];
          if (!receivedOn) missing.push("bank receipt date");
          else if (receivedOn > invoiceDate) missing.push("valid bank receipt date (not after today)");
          if (!date) missing.push("invoice date");
          if (!validPeriod) missing.push("valid period start & end date");
          if (!(invoice.gross > BigInt(0))) missing.push("amount received (THB)");
          if (!confirmed) missing.push("confirmation checkbox above");
          return (
            <>
              <div className={styles.fields}>
                <label className={styles.stampToggle}>
                  <input
                    type="checkbox"
                    checked={confirmed}
                    onChange={(event) => setConfirmed(event.target.checked)}
                  />
                  Prosper payment received &amp; details verified
                </label>
                <button
                  type="button"
                  className={styles.primaryBtn}
                  disabled={missing.length > 0 || syncing || scanning}
                  onClick={saveInvoice}
                >
                  {syncing ? "Saving & approving to Drive…" : "Save numbered invoice / Approve"}
                </button>
              </div>
              <p className={styles.privacyNote}>
                Approval assigns and saves the invoice number, saves the payment slip &amp; PDF copy to Google Drive
                (Saved Invoices), and adds the taxes to Tax Summary.
              </p>
              {missing.length > 0 && (
                <p role="alert">
                  To save a numbered invoice, complete: {missing.join(", ")}.
                </p>
              )}
            </>
          );
        })()}
        {invoiceNo && (
          <div className={styles.actions} style={{ marginTop: "0.85rem" }}>
            {canSync && !editing && (
              <button type="button" disabled={syncing} onClick={startEditing}>
                Edit saved invoice
              </button>
            )}
            {canSync && editing && (
              <>
                <button
                  type="button"
                  className={styles.primaryBtn}
                  disabled={!canPrint || !receivedOn || receivedOn > invoiceDate || syncing}
                  onClick={saveEditedInvoice}
                >
                  {syncing ? "Overwriting saved invoice…" : `Save changes (overwrite ${invoiceNo})`}
                </button>
                <button type="button" disabled={syncing} onClick={cancelEditing}>
                  Cancel editing
                </button>
              </>
            )}
            {canSync && !editing && onGoToCollections && (
              <button type="button" onClick={() => onGoToCollections(invoiceNo)}>
                View payment in Collections →
              </button>
            )}
            {!editing && (
              <button type="button" onClick={onNewInvoice ?? (() => window.location.reload())}>
                Start a new invoice
              </button>
            )}
          </div>
        )}
        {!canSync && <p>Connect Sales Master to issue numbered invoices. You can still save drafts.</p>}
        {saved.error && <p role="alert">{saved.error}</p>}
        {saved.message && <p role="status">{saved.message}</p>}
        {historyStatus && <p role="status">{historyStatus}</p>}
      </section>

      <article
        ref={articleRef}
        className={invoiceNo ? styles.invoice : styles.invoice + (draftPrint ? "" : " " + styles.draftPreview)}
        aria-label={invoiceNo ? "Prosper tax invoice and receipt" : "Prosper tax invoice and receipt draft"}
      >
        <header className={styles.invoiceHeader}>
          <div>
            <Image src="/subata-holdings-invoice.svg" alt="Subata Holdings" width={88} height={88} unoptimized />
            <p>
              <strong>บริษัท ซูบาต้า โฮลดิ้ง จำกัด / Subata Holdings Co., Ltd.</strong>
            </p>
            <p>สำนักงานใหญ่ / Head Office (00000)</p>
            <p>80 Moo 11, Thepkrasattri, Thalang, Phuket 83110, Thailand</p>
            <p>เลขประจำตัวผู้เสียภาษี / Tax ID 0105565188996</p>
            <p>+66 (0) 657 311 044 · {email}</p>
          </div>
          <div>
            <h2>ใบกำกับภาษี / ใบเสร็จรับเงิน</h2>
            <p>
              <strong>Tax Invoice / Receipt</strong>
            </p>
            {!invoiceNo && <p className={styles.noPrint}>ฉบับร่าง / Draft</p>}
            <p>
              <strong>เลขที่ใบแจ้งหนี้ / Invoice Number</strong>{" "}
              {invoiceNo || expectedNo || "Pending issue"}
            </p>
            <p>
              <strong>วันที่ / Date</strong> {formatInvoiceDate(date)}
            </p>
          </div>
        </header>
        <div className={`${styles.invoiceParties} ${styles.customerDetails}`}>
          <div>
            <h3>ลูกค้า / Bill to</h3>
            <p className={styles.customerName}>Prosper Hospitality Co., Ltd.</p>
            <p>101/55 Moo 1, Paklok, Thalang, Phuket 83110, Thailand</p>
            <p>
              <strong>เลขประจำตัวผู้เสียภาษี / Tax ID</strong> 0835565013871
            </p>
            <p>สำนักงานใหญ่ / Head Office (00000)</p>
            <p>+66 65 446 9455</p>
          </div>
          <div>
            <p>
              <strong>อ้างอิง / Reference</strong> {agreement}
            </p>
          </div>
        </div>
        <div className={styles.tableWrap}>
          <table>
            <thead>
              <tr>
                <th scope="col">
                  ลำดับ<small>No.</small>
                </th>
                <th scope="col">
                  รายการ<small>Description</small>
                </th>
                <th scope="col">
                  จำนวน<small>Quantity</small>
                </th>
                <th scope="col">
                  ราคาต่อหน่วย<small>Unit price (THB)</small>
                </th>
                <th scope="col">
                  จำนวนเงิน<small>Amount (THB)</small>
                </th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>1</td>
                <th scope="row">
                  {description}
                  {periodText && " for the period " + periodText}
                </th>
                <td>1</td>
                <td>{formatAmount(invoice.subtotal)}</td>
                <td>{formatAmount(invoice.subtotal)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className={styles.invoiceParties}>
          <InvoicePaymentDetails bank="Bangkok Bank" accountNumber={bankAccount} />
          <div>
            <dl aria-label="Tax and payment summary">
              <div>
                <dt>รวมเงิน / Subtotal</dt>
                <dd>{formatAmount(invoice.subtotal)}</dd>
              </div>
              <div>
                <dt>{vatLabel}</dt>
                <dd>{formatAmount(invoice.vat)}</dd>
              </div>
              <div>
                <dt>ยอดรวมทั้งสิ้น / Grand total</dt>
                <dd>{formatAmount(invoice.gross)}</dd>
              </div>
            </dl>
          </div>
        </div>
        <InvoiceAmountInWords amount={invoice.gross} />
        <footer className={`${styles.invoiceFooter} ${styles.signatureOnly}`}>
          <DirectorStamp key={draftId} editorId="prosper-stamp-editor" initial={stamp} onChange={setStamp} />
        </footer>
      </article>
    </div>
  );
}
